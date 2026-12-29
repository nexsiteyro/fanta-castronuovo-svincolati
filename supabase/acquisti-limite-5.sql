-- FANTA CASTRONUOVO - Limite acquisti per società e sezione Acquisti
-- Migrazione idempotente da eseguire DOPO mercato-aste-2027.sql.
--
-- Regole:
-- * massimo 5 acquisti completati per società (default configurabile);
-- * contano acquisti diretti attivi e aste vinte validate;
-- * un'asta vinta in attesa di validazione e un'asta in corso in cui la
--   società è in testa riservano un posto;
-- * con completati+riservati = limite: niente acquisto diretto, niente
--   aggiunta a nuove aste e niente offerte;
-- * con 5/5 completati: niente nuovi interessi e niente partecipazioni;
-- * dopo il quinto acquisto completato gli interessi residui vengono
--   rimossi e le partecipazioni ad aste non iniziate chiuse;
-- * revoca/non validazione/perdita della leadership liberano il posto;
-- * crediti e rose non vengono modificati.

alter table public.market_settings
  add column if not exists max_purchases_per_team integer not null default 5,
  add column if not exists max_purchases_updated_at timestamptz,
  add column if not exists max_purchases_updated_by uuid
    references public.profiles(id) on delete set null;

alter table public.market_settings
  drop constraint if exists market_settings_max_purchases_check;
alter table public.market_settings
  add constraint market_settings_max_purchases_check
  check (max_purchases_per_team between 0 and 25);

update public.market_settings
   set max_purchases_per_team = coalesce(max_purchases_per_team, 5)
 where id = 1;

create index if not exists direct_purchases_profile_status_idx
  on public.direct_purchases(profile_id, status, purchased_at desc);
create index if not exists auctions_winner_status_idx
  on public.auctions(winner_profile_id, status, outcome);
create index if not exists auctions_leader_status_idx
  on public.auctions(leader_profile_id, status);

-- Lock globale leggero: il mercato ha 8 società e serializzare le sole
-- operazioni che possono occupare/liberare un posto evita corse tra acquisto
-- diretto, offerte simultanee, join, validazione e cambio limite.
create or replace function public.market_purchase_limit_lock()
returns void
language sql security definer set search_path = public
as $$
  select pg_advisory_xact_lock(
    hashtextextended('fanta-market-purchase-limit', 0));
$$;

create or replace function public.market_purchase_limit()
returns integer
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select max_purchases_per_team from public.market_settings where id = 1),
    5);
$$;

create or replace function public.market_purchase_counts(p_profile_id uuid)
returns jsonb
language sql stable security definer set search_path = public
as $$
  with counts as (
    select
      (select count(*)::integer from public.direct_purchases
        where profile_id = p_profile_id and status = 'active') as direct_completed,
      (select count(*)::integer from public.auctions
        where winner_profile_id = p_profile_id
          and status = 'validated' and outcome = 'sold') as auction_completed,
      (select count(*)::integer from public.auctions
        where leader_profile_id = p_profile_id
          and status = 'awaiting_validation') as pending_reserved,
      (select count(*)::integer from public.auctions
        where leader_profile_id = p_profile_id
          and status in ('live','paused')) as leading_reserved
  )
  select jsonb_build_object(
    'profile_id', p_profile_id,
    'limit', public.market_purchase_limit(),
    'direct_completed', direct_completed,
    'auction_completed', auction_completed,
    'completed', direct_completed + auction_completed,
    'pending_reserved', pending_reserved,
    'leading_reserved', leading_reserved,
    'reserved', pending_reserved + leading_reserved,
    'occupied', direct_completed + auction_completed +
      pending_reserved + leading_reserved,
    'remaining', greatest(public.market_purchase_limit() -
      (direct_completed + auction_completed + pending_reserved +
       leading_reserved), 0)
  ) from counts;
$$;

create or replace function public.market_completed_purchases(p_profile_id uuid)
returns integer
language sql stable security definer set search_path = public
as $$
  select (public.market_purchase_counts(p_profile_id)->>'completed')::integer;
$$;

create or replace function public.market_occupied_purchase_slots(p_profile_id uuid)
returns integer
language sql stable security definer set search_path = public
as $$
  select (public.market_purchase_counts(p_profile_id)->>'occupied')::integer;
$$;

create or replace function public.market_can_manifest_interest(p_profile_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.profiles
     where id = p_profile_id and active = true and role = 'admin'
  ) and public.market_completed_purchases(p_profile_id) <
        public.market_purchase_limit();
$$;

create or replace function public.market_assert_purchase_slot_available(
  p_profile_id uuid,
  p_action text default 'acquistare'
) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_counts jsonb := public.market_purchase_counts(p_profile_id);
begin
  if (v_counts->>'completed')::integer >= (v_counts->>'limit')::integer then
    raise exception
      'Limite acquisti completato: %/% acquisti. Non puoi più manifestare interessi, partecipare ad aste o acquistare altri giocatori.',
      v_counts->>'completed', v_counts->>'limit';
  end if;
  if (v_counts->>'occupied')::integer >= (v_counts->>'limit')::integer then
    raise exception
      'Ultimo posto acquisti già occupato o riservato: % completati + % riservati su %. Non puoi % finché un posto non si libera.',
      v_counts->>'completed', v_counts->>'reserved', v_counts->>'limit', p_action;
  end if;
  return v_counts;
end;
$$;

-- Riepilogo pubblico alle società autenticate, come risultati/contatori Aste.
create or replace function public.market_purchase_limit_summary()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_active_user() then
    raise exception 'Account non attivo o non autorizzato.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'server_now', now(),
    'limit', public.market_purchase_limit(),
    'teams', coalesce((
      select jsonb_agg(
        public.market_purchase_counts(p.id) ||
        jsonb_build_object('team_name', p.team_name, 'active', p.active)
        order by p.team_name)
      from public.profiles p
      where p.role = 'admin'
    ), '[]'::jsonb)
  );
end;
$$;

-- Dopo 5/5 completati rimuove gli interessi residui. Se invece l'ultimo
-- posto è soltanto riservato da un'asta in testa/in attesa, sospende le
-- partecipazioni ad aste non iniziate ma conserva gli interessi: se la
-- leadership si perde, la società potrà rientrare nelle aste non iniziate.
create or replace function public.market_purchase_limit_cleanup(
  p_profile_id uuid,
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_counts jsonb;
  v_removed_interests integer := 0;
  v_suspended_participations integer := 0;
  v_row record;
begin
  if p_profile_id is null then
    return jsonb_build_object('removed_interests', 0,
      'suspended_participations', 0);
  end if;
  perform public.market_purchase_limit_lock();
  v_counts := public.market_purchase_counts(p_profile_id);

  if (v_counts->>'completed')::integer >= (v_counts->>'limit')::integer then
    for v_row in
      delete from public.interests i
       where i.admin_id = p_profile_id
         and not exists (
           select 1 from public.auctions a
            where a.player_id = i.player_id
              and a.leader_profile_id = p_profile_id
              and a.status in ('live','paused','awaiting_validation')
         )
      returning i.player_id
    loop
      v_removed_interests := v_removed_interests + 1;
    end loop;
  end if;

  if (v_counts->>'occupied')::integer >= (v_counts->>'limit')::integer then
    for v_row in
      update public.auction_participants ap
         set status = 'removed', joined_at = null, removed_at = p_now
        from public.auctions a
       where a.id = ap.auction_id
         and ap.profile_id = p_profile_id
         and ap.status = 'active'
         and a.status in ('scheduled','waiting')
         and a.started_at is null
      returning ap.auction_id, ap.team_name
    loop
      delete from public.auction_presence
       where auction_id = v_row.auction_id and profile_id = p_profile_id;
      insert into public.auction_events(
        auction_id, actor_profile_id, actor_team_name, action, details)
      values (v_row.auction_id, p_profile_id, v_row.team_name,
        'participant_removed_purchase_limit',
        jsonb_build_object('counts', v_counts));
      v_suspended_participations := v_suspended_participations + 1;
    end loop;
  end if;

  return jsonb_build_object(
    'counts', public.market_purchase_counts(p_profile_id),
    'removed_interests', v_removed_interests,
    'suspended_participations', v_suspended_participations);
end;
$$;

create or replace function public.market_purchase_limit_restore(
  p_profile_id uuid
) returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_counts jsonb;
  v_auction_id uuid;
  v_restored integer := 0;
begin
  if p_profile_id is null then return 0; end if;
  perform public.market_purchase_limit_lock();
  v_counts := public.market_purchase_counts(p_profile_id);
  if (v_counts->>'occupied')::integer >= (v_counts->>'limit')::integer
     or (v_counts->>'completed')::integer >= (v_counts->>'limit')::integer then
    return 0;
  end if;
  for v_auction_id in
    select a.id
      from public.auctions a
      join public.interests i
        on i.player_id = a.player_id and i.admin_id = p_profile_id
      join public.auction_participants ap
        on ap.auction_id = a.id and ap.profile_id = p_profile_id
     where a.status in ('scheduled','waiting')
       and a.started_at is null
       and ap.status = 'removed'
     order by a.scheduled_at, a.created_at
  loop
    perform public.auction_reconcile_participants(v_auction_id);
    if exists (
      select 1 from public.auction_participants
       where auction_id = v_auction_id and profile_id = p_profile_id
         and status = 'active'
    ) then
      v_restored := v_restored + 1;
    end if;
  end loop;
  return v_restored;
end;
$$;

create or replace function public.market_purchase_limit_enforce_all(
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_profile record;
  v_removed integer := 0;
  v_suspended integer := 0;
  v_result jsonb;
begin
  perform public.market_purchase_limit_lock();
  for v_profile in
    select id from public.profiles where role = 'admin' order by team_name
  loop
    v_result := public.market_purchase_limit_cleanup(v_profile.id, p_now);
    v_removed := v_removed + coalesce((v_result->>'removed_interests')::integer, 0);
    v_suspended := v_suspended +
      coalesce((v_result->>'suspended_participations')::integer, 0);
    perform public.market_purchase_limit_restore(v_profile.id);
  end loop;
  return jsonb_build_object('removed_interests', v_removed,
    'suspended_participations', v_suspended);
end;
$$;

-- Nuovi interessi bloccati server-side a 5/5 completati. La policy RLS
-- ripete il controllo; il trigger copre anche scritture security definer.
drop policy if exists interests_insert_own_open on public.interests;
create policy interests_insert_own_open on public.interests
  for insert to authenticated
  with check (
    admin_id = auth.uid()
    and public.is_active_user()
    and public.market_is_open()
    and public.market_can_manifest_interest(auth.uid())
    and exists (
      select 1 from public.players p
       where p.id = player_id and p.market_status = 'available'
    )
  );

-- Partecipanti non iniziati: solo società con un posto libero. L'interesse
-- di chi ha l'ultimo posto riservato resta registrato, ma la partecipazione
-- resta sospesa finché il posto non si libera.
create or replace function public.auction_reconcile_participants(p_auction_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_auction public.auctions;
  v_row record;
begin
  select * into v_auction from public.auctions where id = p_auction_id;
  if not found or v_auction.player_id is null
     or v_auction.status not in ('scheduled','waiting')
     or v_auction.started_at is not null then
    return;
  end if;

  for v_row in
    with desired as (
      select p.id as profile_id, p.team_name
        from public.interests i
        join public.profiles p on p.id = i.admin_id
       where i.player_id = v_auction.player_id
         and p.active = true and p.role = 'admin'
         and public.market_occupied_purchase_slots(p.id) <
             public.market_purchase_limit()
         and public.market_completed_purchases(p.id) <
             public.market_purchase_limit()
    ), upserted as (
      insert into public.auction_participants(auction_id, profile_id, team_name, status)
      select p_auction_id, profile_id, team_name, 'active' from desired
      on conflict (auction_id, profile_id) do update
         set team_name = excluded.team_name,
             status = 'active',
             joined_at = null,
             left_at = null,
             removed_at = null,
             excluded_at = null,
             excluded_by = null
       where public.auction_participants.status = 'removed'
      returning profile_id, team_name
    )
    select * from upserted
  loop
    insert into public.auction_events(
      auction_id, actor_profile_id, actor_team_name, action, details)
    values (p_auction_id, v_row.profile_id, v_row.team_name,
      'participant_joined', jsonb_build_object('source', 'interest'));
  end loop;

  for v_row in
    update public.auction_participants ap
       set status = 'removed', joined_at = null, removed_at = now()
     where ap.auction_id = p_auction_id
       and ap.status = 'active'
       and not exists (
         select 1
           from public.interests i
           join public.profiles p on p.id = i.admin_id
          where i.player_id = v_auction.player_id
            and i.admin_id = ap.profile_id
            and p.active = true and p.role = 'admin'
            and public.market_occupied_purchase_slots(p.id) <
                public.market_purchase_limit()
            and public.market_completed_purchases(p.id) <
                public.market_purchase_limit()
       )
    returning ap.profile_id, ap.team_name
  loop
    delete from public.auction_presence
     where auction_id = p_auction_id and profile_id = v_row.profile_id;
    insert into public.auction_events(
      auction_id, actor_profile_id, actor_team_name, action, details)
    values (p_auction_id, v_row.profile_id, v_row.team_name,
      'participant_removed', jsonb_build_object('source', 'interest_or_purchase_limit'));
  end loop;
end;
$$;

create or replace function public.market_interest_transition_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_id uuid := coalesce(new.player_id, old.player_id);
  v_settings public.market_settings;
  v_state public.player_market_state;
  v_counts jsonb;
begin
  perform public.market_purchase_limit_lock();
  if tg_op = 'INSERT'
     and coalesce(current_setting('app.bypass_purchase_limit_interest', true), '') <> 'on'
     and not public.market_can_manifest_interest(new.admin_id) then
    v_counts := public.market_purchase_counts(new.admin_id);
    raise exception
      'Limite acquisti completato: %/% acquisti. Non puoi più manifestare interessi, partecipare ad aste o acquistare altri giocatori.',
      v_counts->>'completed', v_counts->>'limit';
  end if;

  select * into v_settings from public.market_settings where id = 1;
  if coalesce(v_settings.auto_auctions_enabled, false)
     and now() >= public.market_auctions_open_at() then
    perform public.market_slot_lock();
  end if;
  perform public.auction_lock_player(v_player_id);
  update public.player_market_state
     set auto_schedule_suppressed_at = null,
         auto_schedule_suppressed_by = null
   where player_id = v_player_id;
  v_state := public.market_recalculate_player_state(v_player_id, now(), false, false);
  if v_state.interest_count < 2 then
    perform public.market_cancel_auto_auction_if_below_two(v_player_id, now());
  elsif now() >= public.market_auctions_open_at() then
    perform public.market_schedule_auto_auction_internal(v_player_id, now());
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.market_profile_transition_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_id uuid;
  v_settings public.market_settings;
begin
  if old.active is distinct from new.active or old.role is distinct from new.role then
    perform public.market_purchase_limit_lock();
    select * into v_settings from public.market_settings where id = 1;
    if coalesce(v_settings.auto_auctions_enabled, false)
       and now() >= public.market_auctions_open_at() then
      perform public.market_slot_lock();
    end if;
    for v_player_id in
      select player_id from public.interests where admin_id = new.id
    loop
      perform public.auction_lock_player(v_player_id);
      perform public.market_recalculate_player_state(v_player_id, now(), false, false);
      perform public.market_cancel_auto_auction_if_below_two(v_player_id, now());
      if now() >= public.market_auctions_open_at() then
        perform public.market_schedule_auto_auction_internal(v_player_id, now());
      end if;
    end loop;
    perform public.market_purchase_limit_cleanup(new.id, now());
  end if;
  return new;
end;
$$;

-- Scheduling automatico: servono almeno due società che possano davvero
-- partecipare, cioè con un posto acquisti libero.
create or replace function public.market_schedule_auto_auction_internal(
  p_player_id uuid,
  p_now timestamptz default now()
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.market_settings;
  v_player public.players;
  v_state public.player_market_state;
  v_eligible integer;
  v_slot timestamptz;
  v_auction public.auctions;
begin
  perform public.market_purchase_limit_lock();
  select * into v_settings from public.market_settings where id = 1;
  if not coalesce(v_settings.auto_auctions_enabled, false)
     or p_now < public.market_auctions_open_at() then
    return null;
  end if;

  perform public.market_slot_lock();
  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for update;
  if not found or v_player.market_status <> 'available' then return null; end if;
  v_state := public.market_recalculate_player_state(p_player_id, p_now, false, false);
  select count(distinct i.admin_id) into v_eligible
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id
     and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  if v_state.interest_count < 2 or v_eligible < 2
     or v_state.auto_schedule_suppressed_at is not null then
    return null;
  end if;
  if exists (
    select 1 from public.auctions
     where player_id = p_player_id
       and status in ('scheduled','waiting','live','paused','awaiting_validation')
  ) or exists (
    select 1 from public.auctions
     where player_id = p_player_id and status = 'validated' and outcome = 'sold'
  ) or exists (
    select 1 from public.direct_purchases
     where player_id = p_player_id and status = 'active'
  ) then
    return null;
  end if;

  v_slot := public.market_find_auction_slot(
    greatest(p_now + interval '2 hours', public.market_auctions_open_at()),
    null, null);

  insert into public.auctions(
    player_id, player_name, player_role, player_team, player_quotation,
    scheduled_at, original_scheduled_at, status, scheduling_mode,
    is_recovery, auto_managed, created_by)
  values (
    v_player.id, v_player.name, v_player.role, v_player.team, v_player.quotation,
    v_slot, v_slot,
    case when v_slot <= p_now then 'waiting' else 'scheduled' end,
    'automatic', false, true, null)
  returning * into v_auction;

  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_auction.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();

  insert into public.auction_events(auction_id, actor_team_name, action, details)
  values (v_auction.id, 'Sistema', 'scheduled_automatic',
    jsonb_build_object('scheduled_at', v_slot, 'participants', v_eligible,
      'interests', v_state.interest_count));
  return v_auction.id;
exception when unique_violation then
  return null;
end;
$$;

create or replace function public.market_cancel_auto_auction_if_below_two(
  p_player_id uuid,
  p_now timestamptz default now()
) returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_state public.player_market_state;
  v_eligible integer;
  v_auction record;
  v_cancelled integer := 0;
begin
  perform public.market_purchase_limit_lock();
  perform public.auction_lock_player(p_player_id);
  v_state := public.market_recalculate_player_state(p_player_id, p_now, false, false);
  select count(distinct i.admin_id) into v_eligible
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id
     and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  if v_state.interest_count >= 2 and v_eligible >= 2 then return 0; end if;
  for v_auction in
    select * from public.auctions
     where player_id = p_player_id
       and status in ('scheduled','waiting')
       and started_at is null
     order by scheduled_at, created_at
     for update
  loop
    update public.auctions
       set status = 'cancelled', outcome = 'cancelled',
           bid_deadline_at = null, paused_remaining_ms = null, pause_reason = null,
           finished_at = coalesce(finished_at, p_now)
     where id = v_auction.id;
    insert into public.auction_events(auction_id, actor_team_name, action, details)
    values (v_auction.id, 'Sistema', 'cancelled_below_two_interests',
      jsonb_build_object('interest_count', v_state.interest_count,
        'eligible_participants', v_eligible));
    v_cancelled := v_cancelled + 1;
  end loop;
  return v_cancelled;
end;
$$;

create or replace function public.market_run_auction_automation_internal(
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.market_settings;
  v_auction record;
  v_player record;
  v_state public.player_market_state;
  v_eligible integer;
  v_slot timestamptz;
  v_scheduled integer := 0;
  v_recovered integer := 0;
  v_cancelled integer := 0;
  v_limit_cleanup jsonb;
  v_local_date date := (p_now at time zone 'Europe/Rome')::date;
begin
  perform public.market_purchase_limit_lock();
  v_limit_cleanup := public.market_purchase_limit_enforce_all(p_now);
  select * into v_settings from public.market_settings where id = 1;
  if p_now < public.market_auctions_open_at() then
    return jsonb_build_object('server_now', p_now, 'status', 'before_opening',
      'scheduled', 0, 'recovered', 0, 'cancelled', 0,
      'purchase_limit_cleanup', v_limit_cleanup);
  end if;
  if not coalesce(v_settings.auto_auctions_enabled, false) then
    return jsonb_build_object('server_now', p_now, 'status', 'disabled',
      'scheduled', 0, 'recovered', 0, 'cancelled', 0,
      'purchase_limit_cleanup', v_limit_cleanup);
  end if;

  perform public.market_slot_lock();

  for v_auction in
    select a.*
      from public.auctions a
     where a.status in ('scheduled','waiting')
       and a.started_at is null
       and (a.scheduled_at at time zone 'Europe/Rome')::date < v_local_date
     order by a.scheduled_at, a.created_at
  loop
    perform public.auction_lock_player(v_auction.player_id);
    select * into v_auction from public.auctions
     where id = v_auction.id for update;
    if not found or v_auction.status not in ('scheduled','waiting')
       or v_auction.started_at is not null
       or (v_auction.scheduled_at at time zone 'Europe/Rome')::date >= v_local_date then
      continue;
    end if;
    if v_auction.player_id is null then continue; end if;
    v_state := public.market_recalculate_player_state(
      v_auction.player_id, p_now, false, false);
    select count(distinct i.admin_id) into v_eligible
      from public.interests i
      join public.profiles p on p.id = i.admin_id
     where i.player_id = v_auction.player_id
       and p.active = true and p.role = 'admin'
       and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
       and public.market_completed_purchases(p.id) < public.market_purchase_limit();
    if v_state.interest_count < 2 or v_eligible < 2 then
      if v_auction.auto_managed then
        v_cancelled := v_cancelled +
          public.market_cancel_auto_auction_if_below_two(v_auction.player_id, p_now);
      end if;
      continue;
    end if;
    if not exists (
      select 1 from public.players
       where id = v_auction.player_id and market_status = 'available'
    ) then
      continue;
    end if;

    v_slot := public.market_find_auction_slot(
      greatest(p_now + interval '2 hours', public.market_auctions_open_at()),
      v_auction.id,
      (v_auction.scheduled_at at time zone 'Europe/Rome')::date);

    update public.auctions
       set scheduled_at = v_slot,
           original_scheduled_at = coalesce(original_scheduled_at, scheduled_at),
           status = 'scheduled',
           scheduling_mode = 'recovery',
           is_recovery = true,
           auto_managed = true,
           recovery_count = recovery_count + 1
     where id = v_auction.id;
    update public.auction_participants
       set joined_at = null
     where auction_id = v_auction.id and status = 'active';
    delete from public.auction_presence where auction_id = v_auction.id;
    perform public.auction_reconcile_participants(v_auction.id);
    insert into public.auction_events(auction_id, actor_team_name, action, details)
    values (v_auction.id, 'Sistema', 'recovery_scheduled',
      jsonb_build_object('previous_scheduled_at', v_auction.scheduled_at,
                         'scheduled_at', v_slot,
                         'cutoff', '23:59 Europe/Rome'));
    v_recovered := v_recovered + 1;
  end loop;

  for v_player in
    select p.id
      from public.players p
      join public.player_market_state s on s.player_id = p.id
     where p.market_status = 'available'
       and s.interest_count >= 2
       and s.auto_schedule_suppressed_at is null
       and (
         select count(distinct i.admin_id)
           from public.interests i
           join public.profiles pr on pr.id = i.admin_id
          where i.player_id = p.id
            and pr.active = true and pr.role = 'admin'
            and public.market_occupied_purchase_slots(pr.id) <
                public.market_purchase_limit()
            and public.market_completed_purchases(pr.id) <
                public.market_purchase_limit()
       ) >= 2
       and not exists (
         select 1 from public.auctions a
          where a.player_id = p.id
            and a.status in ('scheduled','waiting','live','paused','awaiting_validation'))
       and not exists (
         select 1 from public.auctions a
          where a.player_id = p.id and a.status = 'validated' and a.outcome = 'sold')
       and not exists (
         select 1 from public.direct_purchases d
          where d.player_id = p.id and d.status = 'active')
     order by s.interest_count desc, s.multi_since asc nulls last, p.name asc
  loop
    if public.market_schedule_auto_auction_internal(v_player.id, p_now) is not null then
      v_scheduled := v_scheduled + 1;
    end if;
  end loop;

  return jsonb_build_object('server_now', p_now, 'status', 'ok',
    'scheduled', v_scheduled, 'recovered', v_recovered,
    'cancelled', v_cancelled, 'purchase_limit_cleanup', v_limit_cleanup);
end;
$$;

-- Acquisto diretto con controllo limite atomico.
create or replace function public.direct_purchase_internal(
  p_actor_id uuid,
  p_player_id uuid,
  p_idempotency_key uuid,
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles;
  v_player public.players;
  v_state public.player_market_state;
  v_purchase public.direct_purchases;
  v_eligible timestamptz;
  v_interest_created timestamptz;
  v_counts jsonb;
  v_cleanup jsonb;
begin
  if p_idempotency_key is null then
    raise exception 'Chiave acquisto mancante.';
  end if;
  perform public.market_purchase_limit_lock();
  select * into v_actor from public.profiles
   where id = p_actor_id and active = true and role = 'admin';
  if not found then
    raise exception 'Solo una società attiva può acquistare direttamente.' using errcode = '42501';
  end if;

  perform public.auction_lock_player(p_player_id);
  select * into v_purchase from public.direct_purchases
   where profile_id = p_actor_id and idempotency_key = p_idempotency_key;
  if found then
    if v_purchase.player_id is distinct from p_player_id then
      raise exception 'Chiave acquisto già utilizzata per un altro giocatore.';
    end if;
    return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
      'purchase_counts', public.market_purchase_counts(p_actor_id),
      'idempotent', true);
  end if;

  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;

  select * into v_purchase from public.direct_purchases
   where player_id = p_player_id and status = 'active';
  if found then
    if v_purchase.profile_id = p_actor_id then
      return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
        'purchase_counts', public.market_purchase_counts(p_actor_id),
        'idempotent', true);
    end if;
    raise exception 'Giocatore già acquistato da un’altra società.';
  end if;

  if not public.market_is_open() then
    raise exception 'Mercato chiuso: acquisto diretto non disponibile.';
  end if;
  if p_now < public.market_purchases_open_at() then
    raise exception 'Gli acquisti aprono il 01/01/2027.';
  end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore non più disponibile.';
  end if;
  v_counts := public.market_assert_purchase_slot_available(
    p_actor_id, 'acquistare direttamente');
  if exists (
    select 1 from public.auctions
     where player_id = p_player_id
       and status in ('scheduled','waiting','live','paused','awaiting_validation')
  ) then
    raise exception 'Acquisto diretto bloccato: esiste già un’asta programmata o in corso.';
  end if;
  if exists (
    select 1 from public.auctions
     where player_id = p_player_id and status = 'validated' and outcome = 'sold'
  ) then
    raise exception 'Giocatore già acquistato tramite asta validata.';
  end if;

  v_state := public.market_recalculate_player_state(p_player_id, p_now, false, false);
  if v_state.interest_count <> 1 or v_state.single_profile_id <> p_actor_id then
    raise exception 'Acquisto diretto consentito solo alla società con l’unico interesse.';
  end if;
  v_eligible := public.market_direct_eligible_at(v_state);
  if v_eligible is null or p_now < v_eligible then
    raise exception 'Acquisto diretto disponibile dal %.',
      to_char(v_eligible at time zone 'Europe/Rome', 'DD/MM/YYYY HH24:MI');
  end if;
  select created_at into v_interest_created
    from public.interests
   where player_id = p_player_id and admin_id = p_actor_id;

  insert into public.direct_purchases(
    player_id, profile_id, team_name, player_name, player_role, player_team,
    player_quotation, price, status, idempotency_key, eligible_since,
    original_interest_created_at, purchased_at)
  values (
    v_player.id, v_actor.id, v_actor.team_name, v_player.name, v_player.role,
    v_player.team, v_player.quotation, 1, 'active', p_idempotency_key,
    v_eligible, v_interest_created, p_now)
  returning * into v_purchase;

  update public.players
     set market_status = 'acquired',
         acquired_at = p_now,
         acquired_by_profile_id = v_actor.id,
         acquired_team_name = v_actor.team_name,
         acquisition_type = 'direct',
         acquisition_price = 1,
         acquisition_auction_id = null
   where id = p_player_id;

  delete from public.interests where player_id = p_player_id;
  v_cleanup := public.market_purchase_limit_cleanup(p_actor_id, p_now);
  perform public.log_activity(v_actor.id, 'direct_purchase',
    v_actor.team_name || ' ha acquistato direttamente ' || v_player.name || ' a 1 credito',
    jsonb_build_object('player_id', p_player_id, 'player_name', v_player.name,
                       'purchase_id', v_purchase.id, 'price', 1,
                       'purchase_counts', public.market_purchase_counts(p_actor_id),
                       'purchase_limit_cleanup', v_cleanup));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'purchase_counts', public.market_purchase_counts(p_actor_id),
    'purchase_limit_cleanup', v_cleanup, 'idempotent', false);
end;
$$;

create or replace function public.direct_purchase_revoke_internal(
  p_actor_id uuid,
  p_purchase_id uuid,
  p_now timestamptz default now()
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles;
  v_purchase public.direct_purchases;
  v_player public.players;
  v_cleanup jsonb;
begin
  perform public.market_purchase_limit_lock();
  select * into v_actor from public.profiles
   where id = p_actor_id and active = true and role = 'super_admin';
  if not found then
    raise exception 'Solo il SUPER ADMIN può revocare un acquisto diretto.' using errcode = '42501';
  end if;
  select player_id into v_purchase.player_id
    from public.direct_purchases where id = p_purchase_id;
  if not found then raise exception 'Acquisto diretto non trovato.'; end if;
  perform public.auction_lock_player(v_purchase.player_id);
  select * into v_purchase from public.direct_purchases
   where id = p_purchase_id for update;
  if v_purchase.status = 'revoked' then
    return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
      'purchase_counts', public.market_purchase_counts(v_purchase.profile_id),
      'idempotent', true);
  end if;
  if v_purchase.player_id is null or v_purchase.profile_id is null then
    raise exception 'Acquisto non revocabile: giocatore o società non più presenti.';
  end if;
  select * into v_player from public.players
   where id = v_purchase.player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'acquired'
     or v_player.acquisition_type <> 'direct'
     or v_player.acquired_by_profile_id <> v_purchase.profile_id then
    raise exception 'Lo stato del giocatore non corrisponde a questo acquisto diretto.';
  end if;

  update public.direct_purchases
     set status = 'revoked', revoked_at = p_now, revoked_by = v_actor.id
   where id = p_purchase_id
  returning * into v_purchase;

  update public.players
     set market_status = 'available',
         acquired_at = null,
         acquired_by_profile_id = null,
         acquired_team_name = null,
         acquisition_type = null,
         acquisition_price = null,
         acquisition_auction_id = null
   where id = v_purchase.player_id;

  perform set_config('app.bypass_purchase_limit_interest', 'on', true);
  insert into public.interests(player_id, admin_id, created_at)
  values (v_purchase.player_id, v_purchase.profile_id,
          coalesce(v_purchase.original_interest_created_at, p_now))
  on conflict (player_id, admin_id) do nothing;
  perform set_config('app.bypass_purchase_limit_interest', 'off', true);
  perform public.market_recalculate_player_state(
    v_purchase.player_id, p_now, false, true);
  perform public.market_purchase_limit_restore(v_purchase.profile_id);
  v_cleanup := public.market_purchase_limit_cleanup(v_purchase.profile_id, p_now);

  perform public.log_activity(v_actor.id, 'direct_purchase_revoked',
    'SUPER ADMIN ha revocato l’acquisto diretto di ' || v_purchase.player_name ||
      ' da parte di ' || v_purchase.team_name,
    jsonb_build_object('player_id', v_purchase.player_id,
                       'player_name', v_purchase.player_name,
                       'purchase_id', v_purchase.id,
                       'team_name', v_purchase.team_name,
                       'purchase_counts',
                         public.market_purchase_counts(v_purchase.profile_id),
                       'purchase_limit_cleanup', v_cleanup));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'purchase_counts', public.market_purchase_counts(v_purchase.profile_id),
    'purchase_limit_cleanup', v_cleanup, 'idempotent', false);
end;
$$;

create or replace function public.market_set_auto_auctions_enabled(p_enabled boolean)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_settings public.market_settings;
  v_automation jsonb := null;
begin
  perform public.market_purchase_limit_lock();
  if p_enabled is null then raise exception 'Scegli se attivare la programmazione automatica.'; end if;
  update public.market_settings
     set auto_auctions_enabled = p_enabled,
         auto_auctions_updated_at = now(),
         auto_auctions_updated_by = v_actor.id
   where id = 1
  returning * into v_settings;
  if p_enabled then
    update public.player_market_state
       set auto_schedule_suppressed_at = null,
           auto_schedule_suppressed_by = null
     where auto_schedule_suppressed_at is not null;
    v_automation := public.market_run_auction_automation_internal(now());
  end if;
  perform public.log_activity(v_actor.id,
    case when p_enabled then 'auto_auctions_enabled' else 'auto_auctions_disabled' end,
    'SUPER ADMIN ha ' || case when p_enabled then 'attivato' else 'disattivato' end ||
      ' la programmazione automatica delle aste',
    jsonb_build_object('enabled', p_enabled, 'automation', v_automation));
  return jsonb_build_object('server_now', now(), 'settings', to_jsonb(v_settings),
    'automation', v_automation);
end;
$$;

create or replace function public.market_set_purchase_limit(p_limit integer)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_old integer;
  v_settings public.market_settings;
  v_cleanup jsonb;
begin
  perform public.market_purchase_limit_lock();
  if p_limit is null or p_limit < 0 or p_limit > 25 then
    raise exception 'Il limite acquisti deve essere tra 0 e 25.';
  end if;
  select max_purchases_per_team into v_old
    from public.market_settings where id = 1 for update;
  update public.market_settings
     set max_purchases_per_team = p_limit,
         max_purchases_updated_at = now(),
         max_purchases_updated_by = v_actor.id
   where id = 1
  returning * into v_settings;
  v_cleanup := public.market_purchase_limit_enforce_all(now());
  perform public.log_activity(v_actor.id, 'purchase_limit_changed',
    'SUPER ADMIN ha impostato il limite massimo a ' || p_limit ||
      ' acquisti per società',
    jsonb_build_object('old_limit', v_old, 'new_limit', p_limit,
      'purchase_limit_cleanup', v_cleanup));
  return jsonb_build_object('server_now', now(), 'settings', to_jsonb(v_settings),
    'purchase_limit_cleanup', v_cleanup,
    'summary', public.market_purchase_limit_summary());
end;
$$;

-- Programmazione manuale: partecipano solo società con posto libero.
create or replace function public.auction_schedule(
  p_player_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_player public.players;
  v_auction public.auctions;
  v_count integer;
  v_eligible integer;
begin
  perform public.market_purchase_limit_lock();
  if p_scheduled_at is null then raise exception 'Scegli data e ora dell’asta.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 01/01/2027 (prima sessione venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A).';
  end if;
  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore già acquistato: asta non programmabile.';
  end if;
  select count(distinct i.admin_id),
         count(distinct i.admin_id) filter (
           where public.market_occupied_purchase_slots(p.id) <
                 public.market_purchase_limit()
             and public.market_completed_purchases(p.id) <
                 public.market_purchase_limit())
    into v_count, v_eligible
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate. Con un solo interesse vale la regola dell’acquisto diretto a 1 credito dal 01/01/2027 (interessi di dicembre) o dopo 2 giorni da quando l’interesse è diventato unico.';
  end if;
  if v_eligible < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate con un posto acquisti libero.';
  end if;
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, original_scheduled_at, status, scheduling_mode,
      is_recovery, auto_managed, manual_override_at, created_by)
    values (v_player.id, v_player.name, v_player.role, v_player.team,
            v_player.quotation, p_scheduled_at, p_scheduled_at,
            case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end,
            'manual', false, false, now(), v_actor.id)
    returning * into v_auction;
  exception when unique_violation then
    raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
  end;
  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_auction.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = p_player_id;
  perform public.auction_log(v_auction.id, v_actor, 'scheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at, 'participants', v_eligible,
                       'interests', v_count, 'scheduling_mode', 'manual'));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_reschedule(
  p_auction_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  perform public.market_purchase_limit_lock();
  if p_scheduled_at is null then raise exception 'Scegli la nuova data e ora.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 01/01/2027 (prima sessione venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A).';
  end if;
  select player_id into v_auction.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status not in ('scheduled','waiting') or v_auction.started_at is not null then
    raise exception 'Puoi riprogrammare solo un’asta non ancora avviata.';
  end if;
  perform public.auction_reconcile_participants(p_auction_id);
  update public.auctions
     set scheduled_at = p_scheduled_at,
         original_scheduled_at = coalesce(original_scheduled_at, scheduled_at),
         status = case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end,
         scheduling_mode = 'manual',
         is_recovery = false,
         auto_managed = false,
         manual_override_at = now()
   where id = p_auction_id returning * into v_auction;
  update public.auction_participants set joined_at = null
   where auction_id = p_auction_id and status = 'active';
  delete from public.auction_presence where auction_id = p_auction_id;
  perform public.auction_log(p_auction_id, v_actor, 'rescheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at, 'manual_override', true));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_join(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_auction public.auctions;
  v_participant public.auction_participants;
  v_has_interest boolean;
begin
  perform public.market_purchase_limit_lock();
  if v_actor.role <> 'admin' then
    raise exception 'Solo una società può manifestare interesse e partecipare.' using errcode = '42501';
  end if;
  perform public.market_assert_purchase_slot_available(
    v_actor.id, 'aggiungerti a nuove aste');
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  if not found or v_auction.player_id is null then
    raise exception 'Asta non trovata.';
  end if;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if v_auction.status not in ('scheduled','waiting') or v_auction.started_at is not null then
    raise exception 'Asta iniziata: non è più possibile aggiungersi.';
  end if;
  if not exists (
    select 1 from public.players
     where id = v_auction.player_id and market_status = 'available'
  ) then
    raise exception 'Giocatore già acquistato.';
  end if;
  perform public.auction_reconcile_participants(p_auction_id);
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if found and v_participant.status = 'active' then
    v_auction := public.auction_refresh_internal(p_auction_id);
    return public.auction_result(v_auction);
  end if;
  if found and v_participant.status in ('left','excluded') then
    raise exception 'Non puoi rientrare in questa asta.';
  end if;
  select exists (
    select 1 from public.interests
     where player_id = v_auction.player_id and admin_id = v_actor.id
  ) into v_has_interest;
  if not v_has_interest then
    if not public.market_is_open() then
      raise exception 'Mercato chiuso: non è possibile manifestare un nuovo interesse.';
    end if;
    insert into public.interests(player_id, admin_id)
    values (v_auction.player_id, v_actor.id)
    on conflict (player_id, admin_id) do nothing;
  end if;
  perform public.auction_reconcile_participants(p_auction_id);
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if not found or v_participant.status <> 'active' then
    raise exception 'Non è stato possibile aggiungerti all’asta.';
  end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_start(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_auction public.auctions;
  v_participant public.auction_participants;
  v_active integer;
  v_present integer;
  v_blocked text;
begin
  perform public.market_purchase_limit_lock();
  if now() < public.market_auctions_open_at() then
    raise exception 'Le aste aprono venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A.';
  end if;
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.player_id is not null and not exists (
    select 1 from public.players
     where id = v_auction.player_id and market_status = 'available'
  ) then
    raise exception 'Giocatore già acquistato.';
  end if;
  perform public.market_purchase_limit_enforce_all(now());
  perform public.auction_reconcile_participants(p_auction_id);
  if v_actor.role <> 'super_admin' then
    select * into v_participant from public.auction_participants
     where auction_id = p_auction_id and profile_id = v_actor.id;
    if not found or v_participant.status <> 'active' then
      raise exception 'Solo una società partecipante con un posto acquisti libero può avviare l’asta.'
        using errcode = '42501';
    end if;
    perform public.auction_touch_presence(p_auction_id, v_actor.id);
  end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status not in ('scheduled','waiting') then
    raise exception 'L’asta non è in attesa di avvio.';
  end if;
  select string_agg(team_name, ', ' order by team_name) into v_blocked
    from public.auction_participants
   where auction_id = p_auction_id and status = 'active'
     and profile_id is not null
     and (public.market_occupied_purchase_slots(profile_id) >=
          public.market_purchase_limit()
       or public.market_completed_purchases(profile_id) >=
          public.market_purchase_limit());
  if v_blocked is not null then
    raise exception 'Asta non avviabile: % ha già occupato tutti i posti acquisti.',
      v_blocked;
  end if;
  select count(*) into v_active from public.auction_participants
   where auction_id = p_auction_id and status = 'active';
  if v_active < 2 then
    raise exception 'Asta in sospeso: servono almeno due società partecipanti attive con un posto acquisti libero.';
  end if;
  if v_actor.role <> 'super_admin' then
    if now() < v_auction.scheduled_at then
      raise exception 'L’asta può essere attivata dalle società solo all’orario programmato.';
    end if;
    select count(*) into v_present
      from public.auction_participants ap
      join public.auction_presence pr
        on pr.auction_id = ap.auction_id and pr.profile_id = ap.profile_id
     where ap.auction_id = p_auction_id and ap.status = 'active'
       and ap.joined_at is not null
       and pr.last_seen_at >= now() - interval '10 seconds';
    if v_present < v_active then
      raise exception 'Asta rimandata: devono entrare tutte le società coinvolte.';
    end if;
  end if;
  update public.auctions
     set status = 'live', started_at = now(),
         bid_deadline_at = now() + interval '25 seconds',
         paused_remaining_ms = null, pause_reason = null,
         disconnect_override = false
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'started',
    jsonb_build_object('admin_override', v_actor.role = 'super_admin'));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_bid(
  p_auction_id uuid, p_amount integer, p_idempotency_key uuid
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_auction public.auctions;
  v_participant public.auction_participants;
  v_minimum integer;
  v_previous_leader uuid;
  v_counts jsonb;
begin
  perform public.market_purchase_limit_lock();
  if p_amount is null or p_amount < 1 or p_amount > 100000 then
    raise exception 'Importo offerta non valido.';
  end if;
  if p_idempotency_key is null then raise exception 'Chiave offerta mancante.'; end if;
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  if not found then raise exception 'Asta non trovata.'; end if;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if exists (select 1 from public.auction_bids
              where auction_id = p_auction_id and profile_id = v_actor.id
                and idempotency_key = p_idempotency_key) then
    return public.auction_result(v_auction) ||
      jsonb_build_object('purchase_counts',
        public.market_purchase_counts(v_actor.id));
  end if;
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if not found or v_participant.status <> 'active' then
    raise exception 'Solo le società partecipanti attive possono offrire.' using errcode = '42501';
  end if;
  v_counts := public.market_assert_purchase_slot_available(
    v_actor.id, 'fare offerte');
  perform public.auction_touch_presence(p_auction_id, v_actor.id);
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status = 'paused' then
    raise exception 'Asta sospesa: attendi la ripresa.';
  end if;
  if v_auction.status <> 'live' then
    raise exception 'L’asta non è in corso.';
  end if;
  if v_auction.leader_profile_id = v_actor.id then
    raise exception 'Sei già in testa: non puoi rilanciare contro te stesso.';
  end if;
  -- Ricontrollo dopo refresh: un'altra transazione non può essersi inserita
  -- grazie al lock globale, ma lo stato dell'asta può essere cambiato.
  v_counts := public.market_assert_purchase_slot_available(
    v_actor.id, 'fare offerte');
  v_minimum := coalesce(v_auction.current_bid + 1, 1);
  if p_amount < v_minimum then
    raise exception 'Offerta troppo bassa: minimo % crediti.', v_minimum;
  end if;
  v_previous_leader := v_auction.leader_profile_id;
  insert into public.auction_bids(auction_id, profile_id, team_name, amount, idempotency_key)
  values (p_auction_id, v_actor.id, v_actor.team_name, p_amount, p_idempotency_key);
  update public.auctions
     set current_bid = p_amount,
         leader_profile_id = v_actor.id,
         leader_team_name = v_actor.team_name,
         bid_deadline_at = now() + interval '25 seconds'
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'bid',
    jsonb_build_object('amount', p_amount,
      'purchase_counts', public.market_purchase_counts(v_actor.id)));
  perform public.market_purchase_limit_cleanup(v_actor.id, now());
  if v_previous_leader is not null and v_previous_leader <> v_actor.id then
    perform public.market_purchase_limit_restore(v_previous_leader);
    perform public.market_purchase_limit_cleanup(v_previous_leader, now());
  end if;
  return public.auction_result(v_auction) ||
    jsonb_build_object('purchase_counts',
      public.market_purchase_counts(v_actor.id));
end;
$$;

create or replace function public.auction_leave(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_auction public.auctions;
  v_participant public.auction_participants;
  v_active integer;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if not found or v_participant.status <> 'active' then
    raise exception 'Non sei un partecipante attivo.' using errcode = '42501';
  end if;
  if v_auction.leader_profile_id = v_actor.id then
    raise exception 'Sei in testa: non puoi lasciare il giocatore e annullare l’offerta vincente.';
  end if;
  if v_auction.status not in ('live','paused') then
    raise exception 'Lascia giocatore è disponibile solo durante l’asta in corso.';
  end if;
  update public.auction_participants
     set status = 'left', left_at = now()
   where auction_id = p_auction_id and profile_id = v_actor.id;
  delete from public.auction_presence
   where auction_id = p_auction_id and profile_id = v_actor.id;
  perform public.auction_log(p_auction_id, v_actor, 'left_player', '{}'::jsonb);
  select count(*) into v_active from public.auction_participants
   where auction_id = p_auction_id and status = 'active';
  if v_active <= 1 and v_auction.current_bid is not null then
    update public.auctions
       set status = 'awaiting_validation', outcome = 'sold',
           bid_deadline_at = null, paused_remaining_ms = null,
           pause_reason = null, finished_at = now()
     where id = p_auction_id returning * into v_auction;
    perform public.auction_log(p_auction_id, v_actor, 'finished',
      jsonb_build_object('outcome', 'sold', 'winner', v_auction.leader_team_name,
                         'price', v_auction.current_bid));
  elsif v_active = 0 then
    update public.auctions
       set status = 'awaiting_validation', outcome = 'unsold',
           bid_deadline_at = null, paused_remaining_ms = null,
           pause_reason = null, finished_at = now()
     where id = p_auction_id returning * into v_auction;
  else
    v_auction := public.auction_refresh_internal(p_auction_id);
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_exclude(
  p_auction_id uuid, p_profile_id uuid
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_target public.auction_participants;
  v_active integer;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.leader_profile_id = p_profile_id then
    raise exception 'Non puoi escludere la società attualmente in testa.';
  end if;
  select * into v_target from public.auction_participants
   where auction_id = p_auction_id and profile_id = p_profile_id;
  if not found or v_target.status <> 'active' then
    raise exception 'Partecipante attivo non trovato.';
  end if;
  update public.auction_participants
     set status = 'excluded', excluded_at = now(), excluded_by = v_actor.id
   where auction_id = p_auction_id and profile_id = p_profile_id;
  delete from public.auction_presence
   where auction_id = p_auction_id and profile_id = p_profile_id;
  perform public.auction_log(p_auction_id, v_actor, 'participant_excluded',
    jsonb_build_object('team_name', v_target.team_name));
  if v_auction.status in ('scheduled','waiting') then
    perform public.auction_reconcile_participants(p_auction_id);
    v_auction := public.auction_refresh_internal(p_auction_id);
  elsif v_auction.status in ('live','paused') then
    select count(*) into v_active from public.auction_participants
     where auction_id = p_auction_id and status = 'active';
    if v_active <= 1 and v_auction.current_bid is not null then
      update public.auctions
         set status = 'awaiting_validation', outcome = 'sold',
             bid_deadline_at = null, paused_remaining_ms = null,
             pause_reason = null, finished_at = now()
       where id = p_auction_id returning * into v_auction;
    elsif v_active = 0 then
      update public.auctions
         set status = 'awaiting_validation', outcome = 'unsold',
             bid_deadline_at = null, paused_remaining_ms = null,
             pause_reason = null, finished_at = now()
       where id = p_auction_id returning * into v_auction;
    else
      v_auction := public.auction_refresh_internal(p_auction_id);
    end if;
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_cancel(
  p_auction_id uuid, p_note text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_leader uuid;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status = 'validated' then
    raise exception 'Un’asta validata non può essere annullata.';
  end if;
  if v_auction.status = 'cancelled' then return public.auction_result(v_auction); end if;
  v_leader := v_auction.leader_profile_id;
  update public.auctions
     set status = 'cancelled', outcome = 'cancelled',
         bid_deadline_at = null, paused_remaining_ms = null, pause_reason = null,
         finished_at = coalesce(finished_at, now()),
         validation_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_auction_id returning * into v_auction;
  if v_auction.player_id is not null then
    update public.player_market_state
       set auto_schedule_suppressed_at = now(),
           auto_schedule_suppressed_by = v_actor.id
     where player_id = v_auction.player_id;
    perform public.market_recalculate_player_state(
      v_auction.player_id, now(), false, false);
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'cancelled',
    jsonb_build_object('note', v_auction.validation_note,
                       'auto_schedule_suppressed', true));
  if v_leader is not null then
    perform public.market_purchase_limit_restore(v_leader);
    perform public.market_purchase_limit_cleanup(v_leader, now());
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_validate(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_winner uuid;
  v_counts jsonb;
  v_cleanup jsonb;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status = 'validated' then return public.auction_result(v_auction); end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'awaiting_validation' then
    raise exception 'Puoi validare solo un’asta conclusa in attesa di validazione.';
  end if;
  if v_auction.leader_profile_id is not null then
    if v_auction.player_id is null or v_auction.leader_profile_id is null then
      raise exception 'Asta venduta senza giocatore o vincitore.';
    end if;
    v_winner := v_auction.leader_profile_id;
    v_counts := public.market_purchase_counts(v_winner);
    if (v_counts->>'occupied')::integer > (v_counts->>'limit')::integer
       or (v_counts->>'completed')::integer >= (v_counts->>'limit')::integer then
      raise exception
        'Validazione bloccata: % ha già %/% acquisti completati e % posti riservati. Non può superare il limite massimo.',
        v_auction.leader_team_name, v_counts->>'completed', v_counts->>'limit',
        v_counts->>'reserved';
    end if;
    if exists (
      select 1 from public.direct_purchases
       where player_id = v_auction.player_id and status = 'active'
    ) then
      raise exception 'Giocatore già acquistato direttamente.';
    end if;
    if not exists (
      select 1 from public.players
       where id = v_auction.player_id and market_status = 'available'
    ) then
      raise exception 'Giocatore non più disponibile.';
    end if;
  end if;

  update public.auctions
     set status = 'validated',
         winner_profile_id = leader_profile_id,
         winner_team_name = leader_team_name,
         final_price = current_bid,
         outcome = case when leader_profile_id is not null then 'sold' else 'unsold' end,
         validated_at = now(), validated_by = v_actor.id
   where id = p_auction_id returning * into v_auction;

  if v_auction.outcome = 'sold' then
    update public.players
       set market_status = 'acquired',
           acquired_at = v_auction.validated_at,
           acquired_by_profile_id = v_auction.winner_profile_id,
           acquired_team_name = v_auction.winner_team_name,
           acquisition_type = 'auction',
           acquisition_price = v_auction.final_price,
           acquisition_auction_id = v_auction.id
     where id = v_auction.player_id;
    delete from public.interests where player_id = v_auction.player_id;
    v_cleanup := public.market_purchase_limit_cleanup(v_winner, now());
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'validated',
    jsonb_build_object('outcome', v_auction.outcome,
                       'winner', v_auction.winner_team_name,
                       'price', v_auction.final_price,
                       'purchase_counts', case when v_winner is null then null
                         else public.market_purchase_counts(v_winner) end,
                       'purchase_limit_cleanup', v_cleanup));
  return public.auction_result(v_auction) ||
    jsonb_build_object('purchase_counts', case when v_winner is null then null
      else public.market_purchase_counts(v_winner) end,
      'purchase_limit_cleanup', v_cleanup);
end;
$$;

create or replace function public.auction_admin_reject(
  p_auction_id uuid, p_note text default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
  v_leader uuid;
begin
  perform public.market_purchase_limit_lock();
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'awaiting_validation' then
    raise exception 'Puoi non validare solo un’asta conclusa in attesa di validazione.';
  end if;
  v_leader := v_auction.leader_profile_id;
  update public.auctions
     set status = 'cancelled', outcome = 'rejected',
         bid_deadline_at = null, paused_remaining_ms = null, pause_reason = null,
         validation_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_auction_id returning * into v_auction;
  if v_auction.player_id is not null then
    update public.player_market_state
       set auto_schedule_suppressed_at = now(),
           auto_schedule_suppressed_by = v_actor.id
     where player_id = v_auction.player_id;
    perform public.market_recalculate_player_state(
      v_auction.player_id, now(), false, false);
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'rejected',
    jsonb_build_object('note', v_auction.validation_note,
                       'auto_schedule_suppressed', true,
                       'released_reservation_for', v_leader));
  if v_leader is not null then
    perform public.market_purchase_limit_restore(v_leader);
    perform public.market_purchase_limit_cleanup(v_leader, now());
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_repeat(
  p_auction_id uuid, p_scheduled_at timestamptz
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_old public.auctions;
  v_new public.auctions;
  v_player public.players;
  v_count integer;
  v_eligible integer;
begin
  perform public.market_purchase_limit_lock();
  if p_scheduled_at is null then raise exception 'Scegli data e ora della nuova asta.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 01/01/2027 (prima sessione venerdì 01/01/2027 alle 21:00, nei giorni senza Serie A).';
  end if;
  select player_id into v_old.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_old.player_id);
  select * into v_old from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_old.status not in ('awaiting_validation','cancelled') then
    raise exception 'Puoi ripetere solo un’asta conclusa non validata o annullata.';
  end if;
  if v_old.player_id is not null then
    select * into v_player from public.players where id = v_old.player_id for update;
    if found and v_player.market_status <> 'available' then
      raise exception 'Giocatore già acquistato: asta non ripetibile.';
    end if;
  end if;
  select count(distinct i.admin_id),
         count(distinct i.admin_id) filter (
           where public.market_occupied_purchase_slots(p.id) <
                 public.market_purchase_limit()
             and public.market_completed_purchases(p.id) <
                 public.market_purchase_limit())
    into v_count, v_eligible
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate.';
  end if;
  if v_eligible < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate con un posto acquisti libero.';
  end if;
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, original_scheduled_at, status, parent_auction_id,
      scheduling_mode, is_recovery, auto_managed, manual_override_at, created_by)
    values (v_old.player_id,
      coalesce(v_player.name, v_old.player_name),
      coalesce(v_player.role, v_old.player_role),
      coalesce(v_player.team, v_old.player_team),
      coalesce(v_player.quotation, v_old.player_quotation),
      p_scheduled_at, p_scheduled_at,
      case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end,
      v_old.id, 'manual', false, false, now(), v_actor.id)
    returning * into v_new;
  exception when unique_violation then
    raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
  end;
  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_new.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin'
     and public.market_occupied_purchase_slots(p.id) < public.market_purchase_limit()
     and public.market_completed_purchases(p.id) < public.market_purchase_limit();
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = v_old.player_id;
  perform public.auction_log(v_new.id, v_actor, 'repeated_from',
    jsonb_build_object('parent_auction_id', p_auction_id,
                       'scheduled_at', p_scheduled_at,
                       'participants', v_eligible, 'interests', v_count));
  return public.auction_result(v_new);
end;
$$;

-- Applica subito l'invariante ai dati esistenti (oggi nessun acquisto).
select public.market_purchase_limit_enforce_all(now());

revoke all on function public.market_purchase_limit_lock() from public, anon, authenticated;
revoke all on function public.market_purchase_limit() from public, anon;
revoke all on function public.market_purchase_counts(uuid) from public, anon;
revoke all on function public.market_completed_purchases(uuid) from public, anon;
revoke all on function public.market_occupied_purchase_slots(uuid) from public, anon;
revoke all on function public.market_can_manifest_interest(uuid) from public, anon;
revoke all on function public.market_assert_purchase_slot_available(uuid, text)
  from public, anon, authenticated;
revoke all on function public.market_purchase_limit_cleanup(uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.market_purchase_limit_restore(uuid)
  from public, anon, authenticated;
revoke all on function public.market_purchase_limit_enforce_all(timestamptz)
  from public, anon, authenticated;

grant execute on function public.market_purchase_limit() to authenticated;
grant execute on function public.market_purchase_counts(uuid) to authenticated;
grant execute on function public.market_completed_purchases(uuid) to authenticated;
grant execute on function public.market_occupied_purchase_slots(uuid) to authenticated;
grant execute on function public.market_can_manifest_interest(uuid) to authenticated;
grant execute on function public.market_purchase_limit_summary() to authenticated;
grant execute on function public.market_set_purchase_limit(integer) to authenticated;
revoke all on function public.market_purchase_limit_summary() from public, anon;
revoke all on function public.market_set_purchase_limit(integer) from public, anon;

comment on column public.market_settings.max_purchases_per_team is
  'Massimo acquisti completati per società; default 5, configurabile dal SUPER ADMIN.';
