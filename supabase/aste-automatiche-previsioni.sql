-- FANTA CASTRONUOVO - Previsione date aste automatiche
-- Migrazione idempotente da eseguire DOPO acquisti-limite-5.sql.
--
-- La previsione e' una simulazione in sola lettura: non crea aste prima
-- dell'apertura acquisti. Replica l'algoritmo reale di automazione:
-- * sessioni martedi'/giovedi' 21:00 Europe/Rome, slot ogni 10 minuti;
-- * massimo 12 aste aperte per sera e nessun conflitto entro 10 minuti;
-- * almeno due ore di preavviso e mai prima di martedì 12/01/2027 21:00;
-- * ordine: piu' interessi, data raggiungimento due interessi, nome;
-- * aste gia' programmate/manuali e recuperi dovuti occupano gli slot;
-- * servono almeno due societa' interessate con un posto acquisti libero;
-- * automazione disattivata o programmazione soppressa dal SUPER ADMIN:
--   nessuna data prevista viene presentata come certa.

create or replace function public.market_eligible_interest_count(
  p_player_id uuid
) returns integer
language sql stable security definer set search_path = public
as $$
  select count(distinct i.admin_id)::integer
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id
     and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) <
         public.market_purchase_limit()
     and public.market_completed_purchases(p.id) <
         public.market_purchase_limit();
$$;

create or replace function public.market_preview_slot_available(
  p_slot timestamptz,
  p_occupied timestamptz[] default '{}'::timestamptz[]
) returns boolean
language sql stable security definer set search_path = public
as $$
  select
    (select count(*)
       from unnest(coalesce(p_occupied, '{}'::timestamptz[])) as occupied_at
      where (occupied_at at time zone 'Europe/Rome')::date =
            (p_slot at time zone 'Europe/Rome')::date) < 12
    and not exists (
      select 1
        from unnest(coalesce(p_occupied, '{}'::timestamptz[])) as occupied_at
       where abs(extract(epoch from (occupied_at - p_slot))) < 600
    );
$$;

-- Stessa costruzione delle date di market_find_auction_slot(), ma sugli
-- slot simulati (aste esistenti + recuperi/previsioni gia' allocati).
create or replace function public.market_preview_find_auction_slot(
  p_not_before timestamptz,
  p_occupied timestamptz[] default '{}'::timestamptz[],
  p_recovery_from date default null
) returns timestamptz
language plpgsql stable security definer set search_path = public
as $$
declare
  v_floor timestamptz := greatest(
    coalesce(p_not_before, now()),
    public.market_auctions_open_at()
  );
  v_start_date date := (v_floor at time zone 'Europe/Rome')::date;
  v_dates date[] := '{}'::date[];
  v_date date;
  v_slot timestamptz;
  v_i integer;
  v_offset integer;
begin
  if p_recovery_from is not null then
    v_date := case extract(isodow from p_recovery_from)::integer
      when 2 then p_recovery_from + 1       -- martedi' -> mercoledi'
      when 3 then p_recovery_from + 1       -- mercoledi' -> giovedi'
      when 4 then p_recovery_from + 5       -- giovedi' -> martedi'
      when 5 then p_recovery_from + 4       -- venerdi' -> martedi'
      when 6 then p_recovery_from + 3       -- sabato -> martedi'
      when 7 then p_recovery_from + 2       -- domenica -> martedi'
      else p_recovery_from + 1              -- lunedi' -> martedi'
    end;
    if v_date < v_start_date then v_date := v_start_date; end if;
    v_dates := array_append(v_dates, v_date);
    if extract(isodow from v_date)::integer = 2 then
      v_dates := array_append(v_dates, v_date + 1);
    end if;
    v_offset := 0;
    while cardinality(v_dates) < 80 loop
      v_date := v_start_date + v_offset;
      if extract(isodow from v_date)::integer in (2,4)
         and not (v_dates @> array[v_date]) then
        v_dates := array_append(v_dates, v_date);
      end if;
      v_offset := v_offset + 1;
    end loop;
  else
    v_offset := 0;
    while cardinality(v_dates) < 80 loop
      v_date := v_start_date + v_offset;
      if extract(isodow from v_date)::integer in (2,4) then
        v_dates := array_append(v_dates, v_date);
      end if;
      v_offset := v_offset + 1;
    end loop;
  end if;

  foreach v_date in array v_dates loop
    for v_i in 0..11 loop
      v_slot := ((v_date::timestamp + time '21:00') at time zone 'Europe/Rome')
        + (v_i * interval '10 minutes');
      if v_slot >= v_floor
         and public.market_preview_slot_available(v_slot, p_occupied) then
        return v_slot;
      end if;
    end loop;
  end loop;
  raise exception 'Nessuno slot asta disponibile nel calendario consentito.';
end;
$$;

create or replace function public.market_auto_auction_preview_internal(
  p_now timestamptz default now()
) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_settings public.market_settings;
  v_floor timestamptz;
  v_local_date date := (p_now at time zone 'Europe/Rome')::date;
  v_occupied timestamptz[] := '{}'::timestamptz[];
  v_items jsonb := '[]'::jsonb;
  v_blocked jsonb := '[]'::jsonb;
  v_auction record;
  v_player record;
  v_slot timestamptz;
  v_eligible integer;
  v_reason text;
begin
  select * into v_settings from public.market_settings where id = 1;
  v_floor := greatest(
    p_now + interval '2 hours',
    public.market_auctions_open_at()
  );

  -- Aste aperte non scadute: occupano gia' data/ora e conteggio serale.
  select coalesce(array_agg(a.scheduled_at order by a.scheduled_at),
                  '{}'::timestamptz[])
    into v_occupied
    from public.auctions a
   where a.status in ('scheduled','waiting','live','paused','awaiting_validation')
     and not (
       a.status in ('scheduled','waiting')
       and a.started_at is null
       and (a.scheduled_at at time zone 'Europe/Rome')::date < v_local_date
     );

  if coalesce(v_settings.auto_auctions_enabled, false) then
    -- Prima simula i recuperi che l'automazione farebbe al prossimo giro:
    -- occupano slot prima delle nuove programmazioni, come nel cron reale.
    for v_auction in
      select a.*
        from public.auctions a
       where a.status in ('scheduled','waiting')
         and a.started_at is null
         and (a.scheduled_at at time zone 'Europe/Rome')::date < v_local_date
       order by a.scheduled_at, a.created_at
    loop
      v_eligible := case when v_auction.player_id is null then 0
        else public.market_eligible_interest_count(v_auction.player_id) end;
      if v_auction.player_id is not null
         and exists (
           select 1
             from public.players p
             join public.player_market_state s on s.player_id = p.id
            where p.id = v_auction.player_id
              and p.market_status = 'available'
              and s.interest_count >= 2
         )
         and v_eligible >= 2 then
        v_slot := public.market_preview_find_auction_slot(
          v_floor,
          v_occupied,
          (v_auction.scheduled_at at time zone 'Europe/Rome')::date
        );
        v_occupied := array_append(v_occupied, v_slot);
      else
        -- Se non recuperabile resta dov'e' (o viene annullata se automatica
        -- e sotto due interessi): in entrambi i casi non occupa uno slot
        -- futuro, ma conserviamo l'orario originale nella simulazione.
        v_occupied := array_append(v_occupied, v_auction.scheduled_at);
      end if;
    end loop;
  else
    select coalesce(array_agg(a.scheduled_at order by a.scheduled_at),
                    '{}'::timestamptz[])
      into v_occupied
      from public.auctions a
     where a.status in ('scheduled','waiting','live','paused','awaiting_validation');
  end if;

  for v_player in
    select p.id, p.name, p.role, p.team, p.quotation,
           s.interest_count, s.multi_since,
           s.auto_schedule_suppressed_at,
           public.market_eligible_interest_count(p.id) as eligible_count,
           coalesce((
             select jsonb_agg(pr.team_name order by pr.team_name)
               from public.interests i
               join public.profiles pr on pr.id = i.admin_id
              where i.player_id = p.id
                and pr.active = true and pr.role = 'admin'
           ), '[]'::jsonb) as teams,
           coalesce((
             select jsonb_agg(pr.team_name order by pr.team_name)
               from public.interests i
               join public.profiles pr on pr.id = i.admin_id
              where i.player_id = p.id
                and pr.active = true and pr.role = 'admin'
                and public.market_occupied_purchase_slots(pr.id) <
                    public.market_purchase_limit()
                and public.market_completed_purchases(pr.id) <
                    public.market_purchase_limit()
           ), '[]'::jsonb) as eligible_teams
      from public.players p
      join public.player_market_state s on s.player_id = p.id
     where p.market_status = 'available'
       and s.interest_count >= 2
       and not exists (
         select 1 from public.auctions a
          where a.player_id = p.id
            and a.status in ('scheduled','waiting','live','paused','awaiting_validation'))
     order by s.interest_count desc, s.multi_since asc nulls last, p.name asc
  loop
    v_reason := null;
    if not coalesce(v_settings.auto_auctions_enabled, false) then
      v_reason := 'automation_disabled';
    elsif v_player.auto_schedule_suppressed_at is not null then
      v_reason := 'suppressed_by_super_admin';
    elsif exists (
      select 1 from public.auctions a
       where a.player_id = v_player.id
         and a.status = 'validated' and a.outcome = 'sold'
    ) or exists (
      select 1 from public.direct_purchases d
       where d.player_id = v_player.id and d.status = 'active'
    ) then
      v_reason := 'already_acquired';
    elsif v_player.eligible_count < 2 then
      v_reason := 'insufficient_eligible_teams';
    end if;

    if v_reason is not null then
      v_blocked := v_blocked || jsonb_build_array(jsonb_build_object(
        'player_id', v_player.id,
        'player_name', v_player.name,
        'player_role', v_player.role,
        'player_team', v_player.team,
        'player_quotation', v_player.quotation,
        'interest_count', v_player.interest_count,
        'eligible_count', v_player.eligible_count,
        'teams', v_player.teams,
        'eligible_teams', v_player.eligible_teams,
        'reason', v_reason
      ));
      continue;
    end if;

    v_slot := public.market_preview_find_auction_slot(
      v_floor, v_occupied, null);
    v_occupied := array_append(v_occupied, v_slot);
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'player_id', v_player.id,
      'player_name', v_player.name,
      'player_role', v_player.role,
      'player_team', v_player.team,
      'player_quotation', v_player.quotation,
      'interest_count', v_player.interest_count,
      'eligible_count', v_player.eligible_count,
      'teams', v_player.teams,
      'eligible_teams', v_player.eligible_teams,
      'predicted_at', v_slot
    ));
  end loop;

  -- Presentazione cronologica; a parita' di orario (non dovrebbe accadere
  -- per il conflitto entro 10 minuti) resta l'ordine di priorita'.
  select coalesce(jsonb_agg(item order by
           (item->>'predicted_at')::timestamptz,
           (item->>'interest_count')::integer desc,
           item->>'player_name'), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(v_items) as item;

  return jsonb_build_object(
    'server_now', p_now,
    'purchases_open_at', public.market_purchases_open_at(),
    'auctions_open_at', public.market_auctions_open_at(),
    'auto_auctions_enabled',
      coalesce(v_settings.auto_auctions_enabled, false),
    'status', case
      when not coalesce(v_settings.auto_auctions_enabled, false)
        then 'disabled'
      when p_now < public.market_auctions_open_at()
        then 'before_opening'
      else 'ok'
    end,
    'items', v_items,
    'blocked', v_blocked,
    'next_predicted_at', case
      when jsonb_array_length(v_items) > 0
        then v_items->0->'predicted_at'
      else null
    end
  );
end;
$$;

create or replace function public.market_auto_auction_preview()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_active_user() then
    raise exception 'Account non attivo o non autorizzato.' using errcode = '42501';
  end if;
  return public.market_auto_auction_preview_internal(now());
end;
$$;

revoke all on function public.market_eligible_interest_count(uuid)
  from public, anon, authenticated;
revoke all on function public.market_preview_slot_available(timestamptz, timestamptz[])
  from public, anon, authenticated;
revoke all on function public.market_preview_find_auction_slot(timestamptz, timestamptz[], date)
  from public, anon, authenticated;
revoke all on function public.market_auto_auction_preview_internal(timestamptz)
  from public, anon, authenticated;
revoke all on function public.market_auto_auction_preview()
  from public, anon;
grant execute on function public.market_auto_auction_preview()
  to authenticated;

comment on function public.market_auto_auction_preview() is
  'Previsione in sola lettura delle prossime aste automatiche: data/ora precise Europe/Rome senza creare aste.';
