-- FANTA CASTRONUOVO - Organizzazione mercato/acquisti e aste automatiche
-- Migrazione idempotente da eseguire DOPO schema.sql, policies.sql e aste.sql.
--
-- Regole:
-- * interessi esprimibili prima dell'apertura acquisti;
-- * acquisti diretti dal 01/01/2027 00:00 Europe/Rome; aste da martedì 12/01/2027 21:00;
-- * un solo interesse: acquisto diretto a 1 credito dal terzo giorno (dopo 2 giorni) dal
--   momento in cui il giocatore è diventato a interesse singolo (mai prima
--   dell'03/01/2027 per gli interessi già presenti a dicembre);
-- * almeno due interessi: aste automatiche martedì/giovedì 21:00 Europe/Rome,
--   una ogni 10 minuti, massimo 12 per sera; mai venerdì-lunedì;
-- * asta non avviata entro le 23:59 Europe/Rome del giorno programmato:
--   recupero automatico nella prima sessione utile consentita;
-- * acquisto diretto revocabile solo dal SUPER ADMIN, con nuovo countdown
--   di 2 giorni dalla revoca;
-- * risultati registrati senza scalare crediti e senza modificare le rose.

create extension if not exists pgcrypto;
create extension if not exists pg_cron;

-- ------------------------------------------------------------ impostazioni
alter table public.market_settings
  add column if not exists purchases_open_at timestamptz not null
    default ('2027-01-01 00:00:00 Europe/Rome'::timestamptz),
  add column if not exists auto_auctions_enabled boolean not null default true,
  add column if not exists auto_auctions_updated_at timestamptz,
  add column if not exists auto_auctions_updated_by uuid
    references public.profiles(id) on delete set null;

update public.market_settings
   set purchases_open_at = '2027-01-01 00:00:00 Europe/Rome'::timestamptz
 where id = 1;

-- ------------------------------------------------------ stato svincolato
alter table public.players
  add column if not exists market_status text not null default 'available',
  add column if not exists acquired_at timestamptz,
  add column if not exists acquired_by_profile_id uuid
    references public.profiles(id) on delete set null,
  add column if not exists acquired_team_name text,
  add column if not exists acquisition_type text,
  add column if not exists acquisition_price integer,
  add column if not exists acquisition_auction_id uuid
    references public.auctions(id) on delete set null;

alter table public.players drop constraint if exists players_market_status_check;
alter table public.players add constraint players_market_status_check
  check (market_status in ('available','acquired'));
alter table public.players drop constraint if exists players_acquisition_type_check;
alter table public.players add constraint players_acquisition_type_check
  check (acquisition_type is null or acquisition_type in ('direct','auction'));
alter table public.players drop constraint if exists players_acquisition_price_check;
alter table public.players add constraint players_acquisition_price_check
  check (acquisition_price is null or acquisition_price > 0);
create index if not exists players_market_status_idx
  on public.players(market_status, name);

-- ------------------------------------------------------ metadati aste
alter table public.auctions
  add column if not exists scheduling_mode text not null default 'manual',
  add column if not exists is_recovery boolean not null default false,
  add column if not exists auto_managed boolean not null default false,
  add column if not exists manual_override_at timestamptz,
  add column if not exists original_scheduled_at timestamptz,
  add column if not exists recovery_count integer not null default 0;

alter table public.auctions drop constraint if exists auctions_scheduling_mode_check;
alter table public.auctions add constraint auctions_scheduling_mode_check
  check (scheduling_mode in ('manual','automatic','recovery'));
alter table public.auctions drop constraint if exists auctions_recovery_count_check;
alter table public.auctions add constraint auctions_recovery_count_check
  check (recovery_count >= 0);
update public.auctions
   set original_scheduled_at = coalesce(original_scheduled_at, scheduled_at)
 where original_scheduled_at is null;
create index if not exists auctions_auto_schedule_idx
  on public.auctions(status, scheduled_at)
  where status in ('scheduled','waiting');

-- ------------------------------------------- stato interessi per giocatore
create table if not exists public.player_market_state (
  player_id uuid primary key references public.players(id) on delete cascade,
  interest_count integer not null default 0 check (interest_count >= 0),
  single_profile_id uuid references public.profiles(id) on delete set null,
  single_since timestamptz,
  multi_since timestamptz,
  direct_reset_at timestamptz,
  auto_schedule_suppressed_at timestamptz,
  auto_schedule_suppressed_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists player_market_state_count_idx
  on public.player_market_state(interest_count, multi_since);
alter table public.player_market_state replica identity full;

-- --------------------------------------------------------- acquisti diretti
create table if not exists public.direct_purchases (
  id uuid primary key default gen_random_uuid(),
  player_id uuid references public.players(id) on delete set null,
  profile_id uuid references public.profiles(id) on delete set null,
  team_name text not null,
  player_name text not null,
  player_role text not null check (player_role in ('P','D','C','A')),
  player_team text not null,
  player_quotation numeric(10,2),
  price integer not null default 1 check (price = 1),
  status text not null default 'active' check (status in ('active','revoked')),
  idempotency_key uuid not null,
  eligible_since timestamptz not null,
  original_interest_created_at timestamptz,
  purchased_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (profile_id, idempotency_key)
);
create unique index if not exists direct_purchases_one_active_player_idx
  on public.direct_purchases(player_id)
  where player_id is not null and status = 'active';
create index if not exists direct_purchases_status_idx
  on public.direct_purchases(status, purchased_at desc);
alter table public.direct_purchases replica identity full;

drop trigger if exists direct_purchases_set_updated_at on public.direct_purchases;
create trigger direct_purchases_set_updated_at
  before update on public.direct_purchases
  for each row execute function public.set_updated_at();

-- --------------------------------------------------------------------- RLS
alter table public.player_market_state enable row level security;
alter table public.direct_purchases enable row level security;
revoke all on public.player_market_state, public.direct_purchases
  from anon, authenticated;
grant select on public.player_market_state, public.direct_purchases
  to authenticated;

drop policy if exists player_market_state_select_active on public.player_market_state;
create policy player_market_state_select_active on public.player_market_state
  for select to authenticated
  using (public.is_active_user());

-- Gli acquisti revocati sono solo audit interno, come le aste annullate.
drop policy if exists direct_purchases_select_active on public.direct_purchases;
create policy direct_purchases_select_active on public.direct_purchases
  for select to authenticated
  using (public.is_active_user() and status = 'active');

-- Un giocatore già acquistato non può ricevere nuovi interessi. La rimozione
-- resta possibile al proprietario dell'interesse (e al SUPER ADMIN per reset).
drop policy if exists interests_insert_own_open on public.interests;
create policy interests_insert_own_open on public.interests
  for insert to authenticated
  with check (
    admin_id = auth.uid()
    and public.is_active_user()
    and public.market_is_open()
    and exists (
      select 1 from public.players p
       where p.id = player_id and p.market_status = 'available'
    )
  );

-- ------------------------------------------------------------ helper tempo
create or replace function public.market_purchases_open_at()
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select coalesce(
    (select purchases_open_at from public.market_settings where id = 1),
    '2027-01-01 00:00:00 Europe/Rome'::timestamptz
  );
$$;

-- Apertura aste separata dagli acquisti diretti: prima sessione
-- martedì 12/01/2027 alle 21:00 Europe/Rome (spostata di una settimana
-- da ste il 27/12/2026 perché nella settimana precedente si gioca).
-- Restituisce le 00:00 del 12/01 così l'automazione del mattino crea
-- già le aste della sera; gli slot restano 21:00-22:50 mar/gio.
create or replace function public.market_auctions_open_at()
returns timestamptz
language sql stable security definer set search_path = public
as $$
  select '2027-01-12 00:00:00 Europe/Rome'::timestamptz;
$$;

create or replace function public.market_direct_eligible_at(
  p_state public.player_market_state
) returns timestamptz
language sql stable security definer set search_path = public
as $$
  select case
    when p_state.interest_count <> 1 or p_state.single_since is null then null
    else greatest(
      public.market_purchases_open_at(),
      p_state.single_since,
      coalesce(p_state.direct_reset_at, '-infinity'::timestamptz)
    ) + interval '2 days'
  end;
$$;

create or replace function public.market_slot_lock()
returns void
language sql security definer set search_path = public
as $$
  select pg_advisory_xact_lock(hashtextextended('fanta-market-auction-slots', 0));
$$;

-- Ricalcola lo stato interessi. p_initial usa le date reali degli interessi
-- esistenti alla prima inizializzazione; le transizioni successive usano
-- p_now, così il ritorno a un solo interesse fa ripartire i 2 giorni.
create or replace function public.market_recalculate_player_state(
  p_player_id uuid,
  p_now timestamptz default now(),
  p_initial boolean default false,
  p_force_single_reset boolean default false
) returns public.player_market_state
language plpgsql security definer set search_path = public
as $$
declare
  v_old public.player_market_state;
  v_state public.player_market_state;
  v_count integer;
  v_single_profile uuid;
  v_first_interest timestamptz;
  v_second_interest timestamptz;
  v_single_since timestamptz;
  v_multi_since timestamptz;
begin
  if p_player_id is null then return null; end if;
  perform public.auction_lock_player(p_player_id);
  select * into v_old from public.player_market_state
   where player_id = p_player_id for update;

  select count(*)::integer,
         (array_agg(i.admin_id order by i.created_at, i.id))[1],
         (array_agg(i.created_at order by i.created_at, i.id))[1],
         (array_agg(i.created_at order by i.created_at, i.id))[2]
    into v_count, v_single_profile, v_first_interest, v_second_interest
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id
     and p.active = true and p.role = 'admin';

  if v_count = 1 then
    if p_force_single_reset then
      v_single_since := p_now;
    elsif v_old.player_id is not null
          and v_old.interest_count = 1
          and v_old.single_profile_id = v_single_profile
          and v_old.single_since is not null then
      v_single_since := v_old.single_since;
    elsif p_initial and v_old.player_id is null then
      v_single_since := coalesce(v_first_interest, p_now);
    else
      v_single_since := p_now;
    end if;
  else
    v_single_profile := null;
    v_single_since := null;
  end if;

  if v_count >= 2 then
    if v_old.player_id is not null
       and v_old.interest_count >= 2
       and v_old.multi_since is not null then
      v_multi_since := v_old.multi_since;
    elsif p_initial and v_old.player_id is null then
      v_multi_since := coalesce(v_second_interest, p_now);
    else
      v_multi_since := p_now;
    end if;
  else
    v_multi_since := null;
  end if;

  insert into public.player_market_state(
    player_id, interest_count, single_profile_id, single_since, multi_since,
    direct_reset_at, auto_schedule_suppressed_at, auto_schedule_suppressed_by,
    updated_at)
  values (
    p_player_id, v_count, v_single_profile, v_single_since, v_multi_since,
    case when p_force_single_reset then p_now else v_old.direct_reset_at end,
    v_old.auto_schedule_suppressed_at, v_old.auto_schedule_suppressed_by, p_now)
  on conflict (player_id) do update set
    interest_count = excluded.interest_count,
    single_profile_id = excluded.single_profile_id,
    single_since = excluded.single_since,
    multi_since = excluded.multi_since,
    direct_reset_at = excluded.direct_reset_at,
    updated_at = excluded.updated_at
  returning * into v_state;
  return v_state;
end;
$$;

-- Inizializzazione una tantum/riparazione: non sovrascrive stati esistenti.
insert into public.player_market_state(player_id)
select id from public.players
on conflict (player_id) do nothing;

do $$
declare v_player_id uuid;
begin
  for v_player_id in
    select p.id
      from public.players p
      join public.player_market_state s on s.player_id = p.id
     where s.single_since is null and s.multi_since is null
       and s.direct_reset_at is null
       and exists (select 1 from public.interests i where i.player_id = p.id)
  loop
    -- La riga vuota appena creata non deve impedire l'uso delle date reali:
    -- la rimuoviamo e ricalcoliamo in modalità iniziale.
    delete from public.player_market_state where player_id = v_player_id;
    perform public.market_recalculate_player_state(v_player_id, now(), true, false);
  end loop;
end;
$$;

-- Se una validazione precedente avesse già un vincitore, il giocatore non
-- deve essere riprogrammato né acquistabile direttamente.
update public.players p
   set market_status = 'acquired',
       acquired_at = coalesce(p.acquired_at, a.validated_at, a.finished_at, now()),
       acquired_by_profile_id = coalesce(p.acquired_by_profile_id, a.winner_profile_id),
       acquired_team_name = coalesce(p.acquired_team_name, a.winner_team_name),
       acquisition_type = coalesce(p.acquisition_type, 'auction'),
       acquisition_price = coalesce(p.acquisition_price, a.final_price),
       acquisition_auction_id = coalesce(p.acquisition_auction_id, a.id)
  from public.auctions a
 where a.player_id = p.id
   and a.status = 'validated' and a.outcome = 'sold'
   and p.market_status = 'available';

-- ------------------------------------------------------- allocazione slot
-- Sessioni regolari: martedì (2) e giovedì (4), 21:00 Europe/Rome,
-- slot ogni 10 minuti, massimo 12 aste aperte per sera.
create or replace function public.market_auction_slot_available(
  p_slot timestamptz,
  p_exclude_auction_id uuid default null
) returns boolean
language sql stable security definer set search_path = public
as $$
  select
    (select count(*)
       from public.auctions a
      where a.status in ('scheduled','waiting','live','paused','awaiting_validation')
        and (p_exclude_auction_id is null or a.id <> p_exclude_auction_id)
        and (a.scheduled_at at time zone 'Europe/Rome')::date =
            (p_slot at time zone 'Europe/Rome')::date) < 12
    and not exists (
      select 1
        from public.auctions a
       where a.status in ('scheduled','waiting','live','paused','awaiting_validation')
         and (p_exclude_auction_id is null or a.id <> p_exclude_auction_id)
         and abs(extract(epoch from (a.scheduled_at - p_slot))) < 600
    );
$$;

create or replace function public.market_find_auction_slot(
  p_not_before timestamptz,
  p_exclude_auction_id uuid default null,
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
    -- Prima data di recupero: mar->mer, gio->mar successivo, mer->gio.
    -- Per date manuali ven-lun si va alla prima sessione consentita (mar).
    v_date := case extract(isodow from p_recovery_from)::integer
      when 2 then p_recovery_from + 1       -- martedì -> mercoledì
      when 3 then p_recovery_from + 1       -- mercoledì -> giovedì
      when 4 then p_recovery_from + 5       -- giovedì -> martedì
      when 5 then p_recovery_from + 4       -- venerdì -> martedì
      when 6 then p_recovery_from + 3       -- sabato -> martedì
      when 7 then p_recovery_from + 2       -- domenica -> martedì
      else p_recovery_from + 1              -- lunedì -> martedì
    end;
    if v_date < v_start_date then v_date := v_start_date; end if;
    v_dates := array_append(v_dates, v_date);
    -- Se il recupero cade di martedì ed è pieno, il mercoledì resta
    -- utilizzabile come recupero straordinario prima del giovedì regolare.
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
         and public.market_auction_slot_available(v_slot, p_exclude_auction_id) then
        return v_slot;
      end if;
    end loop;
  end loop;
  raise exception 'Nessuno slot asta disponibile nel calendario consentito.';
end;
$$;

-- ------------------------------------------------------ scheduling automatico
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
  v_slot timestamptz;
  v_auction public.auctions;
begin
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
  if v_state.interest_count < 2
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

  -- Almeno due ore di preavviso per le nuove programmazioni automatiche;
  -- il backlog presente al 12/01 viene comunque messo nella prima sessione.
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
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';

  insert into public.auction_events(auction_id, actor_team_name, action, details)
  values (v_auction.id, 'Sistema', 'scheduled_automatic',
    jsonb_build_object('scheduled_at', v_slot, 'participants', v_state.interest_count));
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
  v_auction record;
  v_cancelled integer := 0;
begin
  perform public.auction_lock_player(p_player_id);
  v_state := public.market_recalculate_player_state(p_player_id, p_now, false, false);
  if v_state.interest_count >= 2 then return 0; end if;
  for v_auction in
    select * from public.auctions
     where player_id = p_player_id
       and status in ('scheduled','waiting')
       and started_at is null
       and auto_managed = true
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
      jsonb_build_object('interest_count', v_state.interest_count));
    v_cancelled := v_cancelled + 1;
  end loop;
  return v_cancelled;
end;
$$;

-- Automazione server-side: recupero aste non avviate + scheduling backlog.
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
  v_slot timestamptz;
  v_scheduled integer := 0;
  v_recovered integer := 0;
  v_cancelled integer := 0;
  v_local_date date := (p_now at time zone 'Europe/Rome')::date;
begin
  select * into v_settings from public.market_settings where id = 1;
  if p_now < public.market_auctions_open_at() then
    return jsonb_build_object('server_now', p_now, 'status', 'before_opening',
      'scheduled', 0, 'recovered', 0, 'cancelled', 0);
  end if;
  if not coalesce(v_settings.auto_auctions_enabled, false) then
    return jsonb_build_object('server_now', p_now, 'status', 'disabled',
      'scheduled', 0, 'recovered', 0, 'cancelled', 0);
  end if;

  perform public.market_slot_lock();

  -- 1) Recupero: non avviata entro le 23:59 Europe/Rome del giorno previsto.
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
    if v_state.interest_count < 2 then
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

  -- 2) Backlog / nuovi giocatori con almeno due interessi, ordine stabile:
  -- più interessi, poi chi ha raggiunto prima i due interessi, poi nome.
  for v_player in
    select p.id
      from public.players p
      join public.player_market_state s on s.player_id = p.id
     where p.market_status = 'available'
       and s.interest_count >= 2
       and s.auto_schedule_suppressed_at is null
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
    'scheduled', v_scheduled, 'recovered', v_recovered, 'cancelled', v_cancelled);
end;
$$;

create or replace function public.market_run_auction_automation()
returns jsonb
language sql security definer set search_path = public
as $$
  select public.market_run_auction_automation_internal(now());
$$;

-- Trigger interessi: aggiorna stato, annulla automatica sotto due interessi
-- e programma subito quando si raggiungono due interessi dopo il 01/01.
create or replace function public.market_interest_transition_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_id uuid := coalesce(new.player_id, old.player_id);
  v_settings public.market_settings;
  v_state public.player_market_state;
begin
  select * into v_settings from public.market_settings where id = 1;
  if coalesce(v_settings.auto_auctions_enabled, false)
     and now() >= public.market_auctions_open_at() then
    perform public.market_slot_lock();
  end if;
  perform public.auction_lock_player(v_player_id);
  -- Un cambiamento reale degli interessi riabilita la programmazione dopo
  -- un annullamento manuale del SUPER ADMIN.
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

drop trigger if exists interests_market_transition on public.interests;
create trigger interests_market_transition
  after insert or delete on public.interests
  for each row execute function public.market_interest_transition_trigger();

-- Il trigger partecipanti esistente deve girare dopo quello mercato, così
-- l'ordine dei lock è sempre: slot automatici -> giocatore -> asta.
drop trigger if exists interests_auction_participants_sync on public.interests;
drop trigger if exists interests_z_auction_participants_sync on public.interests;
create trigger interests_z_auction_participants_sync
  after insert or delete on public.interests
  for each row execute function public.auction_sync_interest_trigger();

create or replace function public.market_player_state_insert_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.player_market_state(player_id)
  values (new.id)
  on conflict (player_id) do nothing;
  return new;
end;
$$;
drop trigger if exists players_market_state_insert on public.players;
create trigger players_market_state_insert
  after insert on public.players
  for each row execute function public.market_player_state_insert_trigger();

create or replace function public.market_profile_transition_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_id uuid;
  v_settings public.market_settings;
begin
  if old.active is distinct from new.active or old.role is distinct from new.role then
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
  end if;
  return new;
end;
$$;
drop trigger if exists profiles_market_transition on public.profiles;
create trigger profiles_market_transition
  after update of active, role on public.profiles
  for each row execute function public.market_profile_transition_trigger();

-- --------------------------------------------------------- acquisto diretto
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
begin
  if p_idempotency_key is null then
    raise exception 'Chiave acquisto mancante.';
  end if;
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
      'idempotent', true);
  end if;

  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;

  -- Doppio click con chiave diversa: restituisci l'acquisto già registrato.
  select * into v_purchase from public.direct_purchases
   where player_id = p_player_id and status = 'active';
  if found then
    if v_purchase.profile_id = p_actor_id then
      return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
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

  -- Chiude l'interesse: il giocatore esce da Svincolati/Classifica/
  -- Comparatore/immagine interessi. Crediti e rose non vengono toccati.
  delete from public.interests where player_id = p_player_id;
  perform public.log_activity(v_actor.id, 'direct_purchase',
    v_actor.team_name || ' ha acquistato direttamente ' || v_player.name || ' a 1 credito',
    jsonb_build_object('player_id', p_player_id, 'player_name', v_player.name,
                       'purchase_id', v_purchase.id, 'price', 1));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'idempotent', false);
end;
$$;

create or replace function public.direct_purchase_player(
  p_player_id uuid,
  p_idempotency_key uuid
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_actor public.profiles := public.auction_actor();
begin
  return public.direct_purchase_internal(
    v_actor.id, p_player_id, p_idempotency_key, now());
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
begin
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

  -- Ripristina l'interesse originario. Il trigger ricalcola lo stato; poi
  -- forziamo reset/single_since alla revoca: nuovi 2 giorni pieni.
  insert into public.interests(player_id, admin_id, created_at)
  values (v_purchase.player_id, v_purchase.profile_id,
          coalesce(v_purchase.original_interest_created_at, p_now))
  on conflict (player_id, admin_id) do nothing;
  perform public.market_recalculate_player_state(
    v_purchase.player_id, p_now, false, true);

  perform public.log_activity(v_actor.id, 'direct_purchase_revoked',
    'SUPER ADMIN ha revocato l’acquisto diretto di ' || v_purchase.player_name ||
      ' da parte di ' || v_purchase.team_name,
    jsonb_build_object('player_id', v_purchase.player_id,
                       'player_name', v_purchase.player_name,
                       'purchase_id', v_purchase.id,
                       'team_name', v_purchase.team_name));
  return jsonb_build_object('server_now', p_now, 'purchase', to_jsonb(v_purchase),
    'idempotent', false);
end;
$$;

create or replace function public.direct_purchase_admin_revoke(p_purchase_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_actor public.profiles := public.auction_require_super();
begin
  return public.direct_purchase_revoke_internal(v_actor.id, p_purchase_id, now());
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
  if p_enabled is null then raise exception 'Scegli se attivare la programmazione automatica.'; end if;
  update public.market_settings
     set auto_auctions_enabled = p_enabled,
         auto_auctions_updated_at = now(),
         auto_auctions_updated_by = v_actor.id
   where id = 1
  returning * into v_settings;
  if p_enabled then
    -- Riattivare significa riprendere anche i giocatori il cui scheduling era
    -- stato soppresso da un annullamento manuale precedente.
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

-- --------------------------------------------- override RPC aste esistenti
-- Programmazione manuale: solo date dal 12/01/2027 e giocatore disponibile.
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
begin
  if p_scheduled_at is null then raise exception 'Scegli data e ora dell’asta.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 12/01/2027 (prima sessione martedì 12/01/2027 alle 21:00).';
  end if;
  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for update;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  if v_player.market_status <> 'available' then
    raise exception 'Giocatore già acquistato: asta non programmabile.';
  end if;
  select count(distinct i.admin_id) into v_count
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate. Con un solo interesse vale la regola dell’acquisto diretto dal terzo giorno (dopo 2 giorni).';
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
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = p_player_id;
  perform public.auction_log(v_auction.id, v_actor, 'scheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at, 'participants', v_count,
                       'scheduling_mode', 'manual'));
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
  if p_scheduled_at is null then raise exception 'Scegli la nuova data e ora.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 12/01/2027 (prima sessione martedì 12/01/2027 alle 21:00).';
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

-- Join: gli interessi sono consentiti prima del 01/01, ma non per un
-- giocatore già acquistato.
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
  if v_actor.role <> 'admin' then
    raise exception 'Solo una società può manifestare interesse e partecipare.' using errcode = '42501';
  end if;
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

-- Avvio: mai prima dell'apertura acquisti.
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
begin
  if now() < public.market_auctions_open_at() then
    raise exception 'Le aste aprono martedì 12/01/2027 alle 21:00.';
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
  perform public.auction_reconcile_participants(p_auction_id);
  if v_actor.role <> 'super_admin' then
    select * into v_participant from public.auction_participants
     where auction_id = p_auction_id and profile_id = v_actor.id;
    if not found or v_participant.status <> 'active' then
      raise exception 'Solo una società partecipante può avviare l’asta.' using errcode = '42501';
    end if;
    perform public.auction_touch_presence(p_auction_id, v_actor.id);
  end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status not in ('scheduled','waiting') then
    raise exception 'L’asta non è in attesa di avvio.';
  end if;
  select count(*) into v_active from public.auction_participants
   where auction_id = p_auction_id and status = 'active';
  if v_active < 2 then
    raise exception 'Asta in sospeso: servono almeno due società partecipanti attive.';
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

-- Annullamento SUPER ADMIN: sopprime la riprogrammazione automatica finché
-- gli interessi non cambiano o l'automazione non viene riattivata.
create or replace function public.auction_admin_cancel(
  p_auction_id uuid, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  select player_id into v_auction.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status = 'validated' then raise exception 'Un’asta validata non può essere annullata.'; end if;
  if v_auction.status = 'cancelled' then return public.auction_result(v_auction); end if;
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
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'cancelled',
    jsonb_build_object('note', v_auction.validation_note,
                       'auto_schedule_suppressed', true));
  return public.auction_result(v_auction);
end;
$$;

-- Validazione: se venduta, il giocatore risulta acquistato e gli interessi
-- vengono chiusi. Crediti e rose restano invariati.
create or replace function public.auction_admin_validate(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  select player_id into v_auction.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'awaiting_validation' then
    raise exception 'Puoi validare solo un’asta conclusa in attesa di validazione.';
  end if;
  update public.auctions
     set status = 'validated',
         winner_profile_id = leader_profile_id,
         winner_team_name = leader_team_name,
         final_price = current_bid,
         outcome = case when leader_profile_id is not null then 'sold' else 'unsold' end,
         validated_at = now(), validated_by = v_actor.id
   where id = p_auction_id returning * into v_auction;
  if v_auction.outcome = 'sold' and v_auction.player_id is not null then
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
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'validated',
    jsonb_build_object('outcome', v_auction.outcome,
      'winner_team_name', v_auction.winner_team_name,
      'final_price', v_auction.final_price));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_reject(
  p_auction_id uuid, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  select player_id into v_auction.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'awaiting_validation' then
    raise exception 'Puoi non validare solo un’asta conclusa in attesa di validazione.';
  end if;
  update public.auctions
     set status = 'cancelled', outcome = 'rejected',
         validation_note = nullif(btrim(coalesce(p_note, '')), '')
   where id = p_auction_id returning * into v_auction;
  if v_auction.player_id is not null then
    update public.player_market_state
       set auto_schedule_suppressed_at = now(),
           auto_schedule_suppressed_by = v_actor.id
     where player_id = v_auction.player_id;
  end if;
  perform public.auction_log(p_auction_id, v_actor, 'rejected',
    jsonb_build_object('note', v_auction.validation_note,
                       'auto_schedule_suppressed', true));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_repeat(
  p_auction_id uuid, p_scheduled_at timestamptz
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_old public.auctions;
  v_new public.auctions;
  v_player public.players;
  v_count integer;
begin
  if p_scheduled_at is null then raise exception 'Scegli data e ora della nuova asta.'; end if;
  if p_scheduled_at < public.market_auctions_open_at() then
    raise exception 'Le aste possono essere programmate solo dal 12/01/2027 (prima sessione martedì 12/01/2027 alle 21:00).';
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
  select count(distinct i.admin_id) into v_count
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate.';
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
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  update public.player_market_state
     set auto_schedule_suppressed_at = null, auto_schedule_suppressed_by = null
   where player_id = v_old.player_id;
  perform public.auction_log(v_new.id, v_actor, 'repeated_from',
    jsonb_build_object('parent_auction_id', p_auction_id, 'scheduled_at', p_scheduled_at));
  return public.auction_result(v_new);
end;
$$;

-- ------------------------------------------------------------- permessi RPC
revoke all on function public.market_auctions_open_at() from public, anon;
revoke all on function public.market_direct_eligible_at(public.player_market_state)
  from public, anon, authenticated;
revoke all on function public.market_slot_lock() from public, anon, authenticated;
revoke all on function public.market_recalculate_player_state(uuid, timestamptz, boolean, boolean)
  from public, anon, authenticated;
revoke all on function public.market_auction_slot_available(timestamptz, uuid)
  from public, anon, authenticated;
revoke all on function public.market_find_auction_slot(timestamptz, uuid, date)
  from public, anon, authenticated;
revoke all on function public.market_schedule_auto_auction_internal(uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.market_cancel_auto_auction_if_below_two(uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.market_run_auction_automation_internal(timestamptz)
  from public, anon, authenticated;
revoke all on function public.market_run_auction_automation()
  from public, anon, authenticated;
revoke all on function public.market_interest_transition_trigger()
  from public, anon, authenticated;
revoke all on function public.market_player_state_insert_trigger()
  from public, anon, authenticated;
revoke all on function public.market_profile_transition_trigger()
  from public, anon, authenticated;
revoke all on function public.direct_purchase_internal(uuid, uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.direct_purchase_revoke_internal(uuid, uuid, timestamptz)
  from public, anon, authenticated;

revoke all on function public.direct_purchase_player(uuid, uuid) from public, anon;
revoke all on function public.direct_purchase_admin_revoke(uuid) from public, anon;
revoke all on function public.market_set_auto_auctions_enabled(boolean) from public, anon;
grant execute on function public.market_auctions_open_at() to authenticated;
grant execute on function public.direct_purchase_player(uuid, uuid) to authenticated;
grant execute on function public.direct_purchase_admin_revoke(uuid) to authenticated;
grant execute on function public.market_set_auto_auctions_enabled(boolean) to authenticated;

-- Realtime per stato mercato e acquisti diretti.
do $$
declare v_table text;
begin
  foreach v_table in array array['player_market_state','direct_purchases'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public'
         and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;

-- Automazione reale lato server ogni 5 minuti. Prima del 12/01/2027 è no-op.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'fanta-market-auction-automation') then
    perform cron.unschedule('fanta-market-auction-automation');
  end if;
  perform cron.schedule(
    'fanta-market-auction-automation',
    '*/5 * * * *',
    'select public.market_run_auction_automation();'
  );
end;
$$;
