-- FANTA CASTRONUOVO - Sezione indipendente Aste
-- Migrazione idempotente. Collegata agli interessi per sincronizzare i
-- partecipanti fino all'avvio effettivo; all'avvio l'elenco viene bloccato.
-- Le aste annullate/non validate restano solo come audit interno: RLS le
-- nasconde a squadre e SUPER ADMIN, insieme a partecipanti/presenze/
-- offerte/eventi collegati, e non compaiono in liste, sale o conteggi UI.
-- Non legge/modifica crediti, rose, scambi,
-- probabili o formazioni. Tutte le scritture passano da RPC transazionali.

create extension if not exists pgcrypto;

create table if not exists public.auctions (
  id uuid primary key default gen_random_uuid(),
  player_id uuid references public.players(id) on delete set null,
  player_name text not null,
  player_role text not null check (player_role in ('P','D','C','A')),
  player_team text not null,
  player_quotation numeric(10,2),
  scheduled_at timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled','waiting','live','paused','awaiting_validation','validated','cancelled')),
  current_bid integer check (current_bid is null or current_bid > 0),
  leader_profile_id uuid references public.profiles(id) on delete set null,
  leader_team_name text,
  bid_deadline_at timestamptz,
  paused_remaining_ms integer check (paused_remaining_ms is null or paused_remaining_ms >= 0),
  pause_reason text check (pause_reason is null or pause_reason in ('disconnect','manual')),
  disconnect_override boolean not null default false,
  started_at timestamptz,
  finished_at timestamptz,
  outcome text check (outcome is null or outcome in ('sold','unsold','cancelled','rejected')),
  winner_profile_id uuid references public.profiles(id) on delete set null,
  winner_team_name text,
  final_price integer check (final_price is null or final_price > 0),
  validated_at timestamptz,
  validated_by uuid references public.profiles(id) on delete set null,
  validation_note text,
  parent_auction_id uuid references public.auctions(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists auctions_one_open_per_player_idx
  on public.auctions(player_id)
  where player_id is not null
    and status in ('scheduled','waiting','live','paused','awaiting_validation');
create index if not exists auctions_scheduled_idx on public.auctions(scheduled_at);
create index if not exists auctions_status_idx on public.auctions(status, scheduled_at);

create table if not exists public.auction_participants (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  team_name text not null,
  status text not null default 'active' check (status in ('active','left','excluded','removed')),
  joined_at timestamptz,
  left_at timestamptz,
  excluded_at timestamptz,
  excluded_by uuid references public.profiles(id) on delete set null,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (auction_id, profile_id)
);
create index if not exists auction_participants_auction_idx
  on public.auction_participants(auction_id, status);
create index if not exists auction_participants_profile_idx
  on public.auction_participants(profile_id);
alter table public.auction_participants
  add column if not exists removed_at timestamptz;
alter table public.auction_participants
  drop constraint if exists auction_participants_status_check;
alter table public.auction_participants
  add constraint auction_participants_status_check
  check (status in ('active','left','excluded','removed'));

create table if not exists public.auction_presence (
  auction_id uuid not null references public.auctions(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  primary key (auction_id, profile_id)
);

create table if not exists public.auction_bids (
  id uuid primary key default gen_random_uuid(),
  auction_id uuid not null references public.auctions(id) on delete cascade,
  profile_id uuid references public.profiles(id) on delete set null,
  team_name text not null,
  amount integer not null check (amount > 0 and amount <= 100000),
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  unique (auction_id, profile_id, idempotency_key)
);
create index if not exists auction_bids_auction_idx
  on public.auction_bids(auction_id, created_at desc);

create table if not exists public.auction_events (
  id bigint generated always as identity primary key,
  auction_id uuid not null references public.auctions(id) on delete cascade,
  actor_profile_id uuid references public.profiles(id) on delete set null,
  actor_team_name text,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists auction_events_auction_idx
  on public.auction_events(auction_id, created_at desc);

drop trigger if exists auctions_set_updated_at on public.auctions;
create trigger auctions_set_updated_at
  before update on public.auctions
  for each row execute function public.set_updated_at();

alter table public.auctions replica identity full;
alter table public.auction_participants replica identity full;
alter table public.auction_presence replica identity full;
alter table public.auction_bids replica identity full;
alter table public.auction_events replica identity full;

-- --------------------------------------------------------------------- RLS
alter table public.auctions enable row level security;
alter table public.auction_participants enable row level security;
alter table public.auction_presence enable row level security;
alter table public.auction_bids enable row level security;
alter table public.auction_events enable row level security;

revoke all on public.auctions, public.auction_participants,
  public.auction_presence, public.auction_bids, public.auction_events
  from anon, authenticated;
grant select on public.auctions, public.auction_participants,
  public.auction_presence, public.auction_bids, public.auction_events
  to authenticated;

create or replace function public.auction_is_visible(p_auction_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.auctions
    where id = p_auction_id and status <> 'cancelled'
  );
$$;
revoke all on function public.auction_is_visible(uuid) from public, anon;
grant execute on function public.auction_is_visible(uuid) to authenticated;

create or replace function public.auction_is_participant(p_auction_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select public.auction_is_visible(p_auction_id) and exists (
    select 1 from public.auction_participants
    where auction_id = p_auction_id and profile_id = auth.uid()
      and status <> 'removed'
  );
$$;
revoke all on function public.auction_is_participant(uuid) from public, anon;
grant execute on function public.auction_is_participant(uuid) to authenticated;

drop policy if exists auctions_select_active on public.auctions;
create policy auctions_select_active on public.auctions
  for select to authenticated
  using (public.is_active_user() and status <> 'cancelled');

drop policy if exists auction_participants_select_active on public.auction_participants;
create policy auction_participants_select_active on public.auction_participants
  for select to authenticated
  using (public.is_active_user() and public.auction_is_visible(auction_id));

drop policy if exists auction_presence_select_room on public.auction_presence;
create policy auction_presence_select_room on public.auction_presence
  for select to authenticated
  using (public.auction_is_visible(auction_id)
    and (public.is_super_admin() or public.auction_is_participant(auction_id)));

drop policy if exists auction_bids_select_room on public.auction_bids;
create policy auction_bids_select_room on public.auction_bids
  for select to authenticated
  using (public.auction_is_visible(auction_id)
    and (public.is_super_admin() or public.auction_is_participant(auction_id)));

drop policy if exists auction_events_select_room on public.auction_events;
create policy auction_events_select_room on public.auction_events
  for select to authenticated
  using (public.auction_is_visible(auction_id)
    and (public.is_super_admin() or public.auction_is_participant(auction_id)));

-- ------------------------------------------------------------ helper interni
create or replace function public.auction_actor()
returns public.profiles
language plpgsql stable security definer set search_path = public
as $$
declare v_profile public.profiles;
begin
  select * into v_profile from public.profiles
   where id = auth.uid() and active = true;
  if not found then
    raise exception 'Account non attivo o non autorizzato.' using errcode = '42501';
  end if;
  return v_profile;
end;
$$;

create or replace function public.auction_require_super()
returns public.profiles
language plpgsql stable security definer set search_path = public
as $$
declare v_profile public.profiles := public.auction_actor();
begin
  if v_profile.role <> 'super_admin' then
    raise exception 'Solo il SUPER ADMIN può eseguire questa operazione.' using errcode = '42501';
  end if;
  return v_profile;
end;
$$;

create or replace function public.auction_log(
  p_auction_id uuid, p_actor public.profiles, p_action text,
  p_details jsonb default '{}'::jsonb
) returns void
language sql security definer set search_path = public
as $$
  insert into public.auction_events(auction_id, actor_profile_id, actor_team_name, action, details)
  values (p_auction_id, p_actor.id, p_actor.team_name, p_action, coalesce(p_details, '{}'::jsonb));
$$;

create or replace function public.auction_result(p_auction public.auctions)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('server_now', now(), 'auction', to_jsonb(p_auction));
$$;


create or replace function public.auction_lock_player(p_player_id uuid)
returns void
language sql security definer set search_path = public
as $$
  select pg_advisory_xact_lock(hashtextextended(p_player_id::text, 0))
   where p_player_id is not null;
$$;

-- Sincronizza i partecipanti con gli interessi correnti finché l'asta non è
-- stata avviata. Il chiamante deve avere il lock sulla riga asta; le RPC e il
-- trigger sugli interessi acquisiscono prima il lock consultivo sul giocatore,
-- così join e avvio simultanei vengono serializzati.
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
       )
    returning ap.profile_id, ap.team_name
  loop
    delete from public.auction_presence
     where auction_id = p_auction_id and profile_id = v_row.profile_id;
    insert into public.auction_events(
      auction_id, actor_profile_id, actor_team_name, action, details)
    values (p_auction_id, v_row.profile_id, v_row.team_name,
      'participant_removed', jsonb_build_object('source', 'interest_removed'));
  end loop;
end;
$$;

create or replace function public.auction_sync_interest_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_id uuid := coalesce(new.player_id, old.player_id);
  v_auction_id uuid;
begin
  perform public.auction_lock_player(v_player_id);
  for v_auction_id in
    select id from public.auctions
     where player_id = v_player_id
       and status in ('scheduled','waiting')
       and started_at is null
     order by scheduled_at, created_at
     for update
  loop
    perform public.auction_reconcile_participants(v_auction_id);
  end loop;
  return coalesce(new, old);
end;
$$;

drop trigger if exists interests_auction_participants_sync on public.interests;
create trigger interests_auction_participants_sync
  after insert or delete on public.interests
  for each row execute function public.auction_sync_interest_trigger();

create or replace function public.auction_finish_internal(p_auction_id uuid)
returns public.auctions
language plpgsql security definer set search_path = public
as $$
declare v_auction public.auctions;
begin
  update public.auctions
     set status = 'awaiting_validation',
         bid_deadline_at = null,
         paused_remaining_ms = null,
         pause_reason = null,
         disconnect_override = false,
         finished_at = coalesce(finished_at, now()),
         outcome = case when leader_profile_id is not null then 'sold' else 'unsold' end
   where id = p_auction_id
  returning * into v_auction;
  insert into public.auction_events(auction_id, actor_team_name, action, details)
  values (p_auction_id, 'Sistema', 'finished', jsonb_build_object(
    'outcome', v_auction.outcome,
    'leader_team_name', v_auction.leader_team_name,
    'current_bid', v_auction.current_bid));
  return v_auction;
end;
$$;

-- Aggiorna transizioni dipendenti dal tempo/presenza. Il chiamante deve aver
-- già acquisito il lock sulla riga asta (o questa funzione lo acquisisce).
create or replace function public.auction_refresh_internal(p_auction_id uuid)
returns public.auctions
language plpgsql security definer set search_path = public
as $$
declare
  v_auction public.auctions;
  v_now timestamptz := now();
  v_stale_effective timestamptz;
  v_has_stale boolean;
  v_all_joined_fresh boolean;
begin
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  perform public.auction_reconcile_participants(p_auction_id);

  if v_auction.status = 'scheduled' and v_now >= v_auction.scheduled_at then
    update public.auctions set status = 'waiting' where id = p_auction_id
    returning * into v_auction;
    insert into public.auction_events(auction_id, actor_team_name, action)
    values (p_auction_id, 'Sistema', 'waiting');
  end if;

  -- Partecipanti che erano entrati e non inviano heartbeat da oltre 10s.
  select min(coalesce(pr.last_seen_at, ap.joined_at) + interval '10 seconds'),
         count(*) > 0
    into v_stale_effective, v_has_stale
    from public.auction_participants ap
    left join public.auction_presence pr
      on pr.auction_id = ap.auction_id and pr.profile_id = ap.profile_id
   where ap.auction_id = p_auction_id
     and ap.status = 'active'
     and ap.joined_at is not null
     and coalesce(pr.last_seen_at, ap.joined_at) < v_now - interval '10 seconds';

  select not exists (
    select 1
      from public.auction_participants ap
      left join public.auction_presence pr
        on pr.auction_id = ap.auction_id and pr.profile_id = ap.profile_id
     where ap.auction_id = p_auction_id
       and ap.status = 'active'
       and ap.joined_at is not null
       and coalesce(pr.last_seen_at, ap.joined_at) < v_now - interval '10 seconds'
  ) into v_all_joined_fresh;

  if v_auction.status = 'live' then
    if v_auction.disconnect_override and not v_has_stale then
      update public.auctions set disconnect_override = false where id = p_auction_id
      returning * into v_auction;
    end if;
    if v_has_stale and not v_auction.disconnect_override
       and v_stale_effective <= v_auction.bid_deadline_at then
      update public.auctions
         set status = 'paused',
             pause_reason = 'disconnect',
             paused_remaining_ms = greatest(0,
               floor(extract(epoch from (bid_deadline_at - v_stale_effective)) * 1000)::integer),
             bid_deadline_at = null
       where id = p_auction_id
      returning * into v_auction;
      insert into public.auction_events(auction_id, actor_team_name, action, details)
      values (p_auction_id, 'Sistema', 'paused_disconnect',
              jsonb_build_object('remaining_ms', v_auction.paused_remaining_ms));
    elsif v_now >= v_auction.bid_deadline_at then
      v_auction := public.auction_finish_internal(p_auction_id);
    end if;
  elsif v_auction.status = 'paused' and v_auction.pause_reason = 'disconnect'
        and v_all_joined_fresh then
    update public.auctions
       set status = 'live',
           bid_deadline_at = v_now + (coalesce(paused_remaining_ms, 0) * interval '1 millisecond'),
           paused_remaining_ms = null,
           pause_reason = null,
           disconnect_override = false
     where id = p_auction_id
    returning * into v_auction;
    insert into public.auction_events(auction_id, actor_team_name, action, details)
    values (p_auction_id, 'Sistema', 'resumed_reconnect',
            jsonb_build_object('bid_deadline_at', v_auction.bid_deadline_at));
  end if;
  return v_auction;
end;
$$;

create or replace function public.auction_touch_presence(
  p_auction_id uuid, p_profile_id uuid
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  update public.auction_participants
     set joined_at = coalesce(joined_at, now())
   where auction_id = p_auction_id and profile_id = p_profile_id and status = 'active';
  insert into public.auction_presence(auction_id, profile_id, last_seen_at)
  values (p_auction_id, p_profile_id, now())
  on conflict (auction_id, profile_id) do update set last_seen_at = excluded.last_seen_at;
end;
$$;

revoke all on function public.auction_actor() from public, anon, authenticated;
revoke all on function public.auction_require_super() from public, anon, authenticated;
revoke all on function public.auction_log(uuid, public.profiles, text, jsonb) from public, anon, authenticated;
revoke all on function public.auction_lock_player(uuid) from public, anon, authenticated;
revoke all on function public.auction_reconcile_participants(uuid) from public, anon, authenticated;
revoke all on function public.auction_sync_interest_trigger() from public, anon, authenticated;
revoke all on function public.auction_result(public.auctions) from public, anon, authenticated;
revoke all on function public.auction_finish_internal(uuid) from public, anon, authenticated;
revoke all on function public.auction_refresh_internal(uuid) from public, anon, authenticated;
revoke all on function public.auction_touch_presence(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------- RPC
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
  perform public.auction_lock_player(p_player_id);
  select * into v_player from public.players where id = p_player_id for share;
  if not found then raise exception 'Giocatore non trovato.'; end if;
  select count(distinct i.admin_id) into v_count
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non programmabile: servono almeno due società interessate. Con un solo interesse il giocatore resta in sospeso.';
  end if;
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, status, created_by)
    values (v_player.id, v_player.name, v_player.role, v_player.team,
            v_player.quotation, p_scheduled_at,
            case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end,
            v_actor.id)
    returning * into v_auction;
  exception when unique_violation then
    raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
  end;
  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_auction.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = p_player_id and p.active = true and p.role = 'admin';
  perform public.auction_log(v_auction.id, v_actor, 'scheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at, 'participants', v_count));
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
         status = case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'rescheduled',
    jsonb_build_object('scheduled_at', p_scheduled_at));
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

create or replace function public.auction_heartbeat(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_actor();
  v_participant public.auction_participants;
  v_auction public.auctions;
begin
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status = 'cancelled' then
    -- Solo segnale transitorio al client già in sala, per chiuderla subito:
    -- nessuna presenza aggiornata e nessuna riga leggibile via RLS.
    return public.auction_result(v_auction);
  end if;
  if v_actor.role <> 'super_admin' then
    select * into v_participant from public.auction_participants
     where auction_id = p_auction_id and profile_id = v_actor.id;
    if not found or v_participant.status <> 'active' then
      raise exception 'Solo le società partecipanti possono entrare nella sala.' using errcode = '42501';
    end if;
    perform public.auction_touch_presence(p_auction_id, v_actor.id);
  end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_refresh_all()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  perform public.auction_actor();
  for v_id in
    select id from public.auctions
     where status in ('scheduled','waiting','live','paused')
     order by scheduled_at
  loop
    perform public.auction_refresh_internal(v_id);
  end loop;
  return jsonb_build_object('server_now', now());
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
begin
  select player_id into v_auction.player_id
    from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_auction.player_id);
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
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
begin
  if p_amount is null or p_amount < 1 or p_amount > 100000 then
    raise exception 'Importo offerta non valido.';
  end if;
  if p_idempotency_key is null then raise exception 'Chiave offerta mancante.'; end if;
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if exists (select 1 from public.auction_bids
              where auction_id = p_auction_id and profile_id = v_actor.id
                and idempotency_key = p_idempotency_key) then
    return public.auction_result(v_auction);
  end if;
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if not found or v_participant.status <> 'active' then
    raise exception 'Solo le società partecipanti attive possono offrire.' using errcode = '42501';
  end if;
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
  v_minimum := coalesce(v_auction.current_bid + 1, 1);
  if p_amount < v_minimum then
    raise exception 'Offerta troppo bassa: minimo % crediti.', v_minimum;
  end if;
  insert into public.auction_bids(auction_id, profile_id, team_name, amount, idempotency_key)
  values (p_auction_id, v_actor.id, v_actor.team_name, p_amount, p_idempotency_key);
  update public.auctions
     set current_bid = p_amount,
         leader_profile_id = v_actor.id,
         leader_team_name = v_actor.team_name,
         bid_deadline_at = now() + interval '25 seconds'
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'bid',
    jsonb_build_object('amount', p_amount));
  return public.auction_result(v_auction);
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
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  select * into v_participant from public.auction_participants
   where auction_id = p_auction_id and profile_id = v_actor.id;
  if not found then raise exception 'Non sei tra le società partecipanti.' using errcode = '42501'; end if;
  if v_participant.status = 'left' then return public.auction_result(v_auction); end if;
  if v_participant.status <> 'active' then raise exception 'Partecipazione non attiva.'; end if;
  perform public.auction_touch_presence(p_auction_id, v_actor.id);
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status in ('awaiting_validation','validated','cancelled') then
    raise exception 'L’asta è già conclusa.';
  end if;
  if v_auction.leader_profile_id = v_actor.id then
    raise exception 'Sei in testa con l’offerta più alta: non puoi lasciare il giocatore.';
  end if;
  update public.auction_participants
     set status = 'left', left_at = now()
   where auction_id = p_auction_id and profile_id = v_actor.id;
  perform public.auction_log(p_auction_id, v_actor, 'left');
  select count(*) into v_active from public.auction_participants
   where auction_id = p_auction_id and status = 'active';
  if v_auction.status in ('live','paused') and v_active = 0 then
    v_auction := public.auction_finish_internal(p_auction_id);
  elsif v_auction.status in ('live','paused') and v_active = 1
        and v_auction.leader_profile_id is not null then
    v_auction := public.auction_finish_internal(p_auction_id);
  else
    v_auction := public.auction_refresh_internal(p_auction_id);
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_pause(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  v_auction := public.auction_refresh_internal(p_auction_id);
  if v_auction.status <> 'live' then raise exception 'Puoi sospendere solo un’asta in corso.'; end if;
  update public.auctions
     set status = 'paused', pause_reason = 'manual',
         paused_remaining_ms = greatest(0,
           floor(extract(epoch from (bid_deadline_at - now())) * 1000)::integer),
         bid_deadline_at = null
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'paused_manual',
    jsonb_build_object('remaining_ms', v_auction.paused_remaining_ms));
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_resume(p_auction_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status <> 'paused' then raise exception 'L’asta non è sospesa.'; end if;
  update public.auctions
     set status = 'live',
         bid_deadline_at = now() + (coalesce(paused_remaining_ms, 0) * interval '1 millisecond'),
         paused_remaining_ms = null, pause_reason = null,
         disconnect_override = true
   where id = p_auction_id returning * into v_auction;
  perform public.auction_log(p_auction_id, v_actor, 'resumed_admin');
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
  v_participant public.auction_participants;
  v_active integer;
begin
  select * into v_auction from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_auction.status in ('awaiting_validation','validated','cancelled') then
    raise exception 'L’asta è già conclusa.';
  end if;
  if v_auction.leader_profile_id = p_profile_id then
    raise exception 'Non puoi escludere la società in testa: annulla o ripeti l’asta.';
  end if;
  update public.auction_participants
     set status = 'excluded', excluded_at = now(), excluded_by = v_actor.id
   where auction_id = p_auction_id and profile_id = p_profile_id and status = 'active'
  returning * into v_participant;
  if not found then raise exception 'Partecipante attivo non trovato.'; end if;
  perform public.auction_log(p_auction_id, v_actor, 'participant_excluded',
    jsonb_build_object('profile_id', p_profile_id, 'team_name', v_participant.team_name));
  select count(*) into v_active from public.auction_participants
   where auction_id = p_auction_id and status = 'active';
  if v_auction.status in ('live','paused') and v_active = 0 then
    v_auction := public.auction_finish_internal(p_auction_id);
  elsif v_auction.status in ('live','paused') and v_active = 1
        and v_auction.leader_profile_id is not null then
    v_auction := public.auction_finish_internal(p_auction_id);
  else
    v_auction := public.auction_refresh_internal(p_auction_id);
  end if;
  return public.auction_result(v_auction);
end;
$$;

create or replace function public.auction_admin_cancel(
  p_auction_id uuid, p_note text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_actor public.profiles := public.auction_require_super();
  v_auction public.auctions;
begin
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
  perform public.auction_log(p_auction_id, v_actor, 'cancelled',
    jsonb_build_object('note', v_auction.validation_note));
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
begin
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
  perform public.auction_log(p_auction_id, v_actor, 'rejected',
    jsonb_build_object('note', v_auction.validation_note));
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
  select player_id into v_old.player_id from public.auctions where id = p_auction_id;
  perform public.auction_lock_player(v_old.player_id);
  select * into v_old from public.auctions where id = p_auction_id for update;
  if not found then raise exception 'Asta non trovata.'; end if;
  if v_old.status not in ('awaiting_validation','cancelled') then
    raise exception 'Puoi ripetere solo un’asta conclusa non validata o annullata.';
  end if;
  select count(distinct i.admin_id) into v_count
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  if v_count < 2 then
    raise exception 'Asta non ripetibile: servono almeno due società interessate.';
  end if;
  if v_old.player_id is not null then
    select * into v_player from public.players where id = v_old.player_id;
  end if;
  begin
    insert into public.auctions(
      player_id, player_name, player_role, player_team, player_quotation,
      scheduled_at, status, parent_auction_id, created_by)
    values (v_old.player_id,
      coalesce(v_player.name, v_old.player_name),
      coalesce(v_player.role, v_old.player_role),
      coalesce(v_player.team, v_old.player_team),
      coalesce(v_player.quotation, v_old.player_quotation),
      p_scheduled_at,
      case when p_scheduled_at <= now() then 'waiting' else 'scheduled' end,
      v_old.id, v_actor.id)
    returning * into v_new;
  exception when unique_violation then
    raise exception 'Esiste già un’asta aperta o da validare per questo giocatore.';
  end;
  insert into public.auction_participants(auction_id, profile_id, team_name)
  select v_new.id, p.id, p.team_name
    from public.interests i
    join public.profiles p on p.id = i.admin_id
   where i.player_id = v_old.player_id and p.active = true and p.role = 'admin';
  perform public.auction_log(v_new.id, v_actor, 'repeated_from',
    jsonb_build_object('parent_auction_id', p_auction_id, 'scheduled_at', p_scheduled_at));
  return public.auction_result(v_new);
end;
$$;

revoke all on function public.auction_schedule(uuid, timestamptz) from public, anon;
revoke all on function public.auction_reschedule(uuid, timestamptz) from public, anon;
revoke all on function public.auction_join(uuid) from public, anon;
revoke all on function public.auction_heartbeat(uuid) from public, anon;
revoke all on function public.auction_refresh_all() from public, anon;
revoke all on function public.auction_start(uuid) from public, anon;
revoke all on function public.auction_bid(uuid, integer, uuid) from public, anon;
revoke all on function public.auction_leave(uuid) from public, anon;
revoke all on function public.auction_admin_pause(uuid) from public, anon;
revoke all on function public.auction_admin_resume(uuid) from public, anon;
revoke all on function public.auction_admin_exclude(uuid, uuid) from public, anon;
revoke all on function public.auction_admin_cancel(uuid, text) from public, anon;
revoke all on function public.auction_admin_validate(uuid) from public, anon;
revoke all on function public.auction_admin_reject(uuid, text) from public, anon;
revoke all on function public.auction_admin_repeat(uuid, timestamptz) from public, anon;
grant execute on function public.auction_schedule(uuid, timestamptz) to authenticated;
grant execute on function public.auction_reschedule(uuid, timestamptz) to authenticated;
grant execute on function public.auction_join(uuid) to authenticated;
grant execute on function public.auction_heartbeat(uuid) to authenticated;
grant execute on function public.auction_refresh_all() to authenticated;
grant execute on function public.auction_start(uuid) to authenticated;
grant execute on function public.auction_bid(uuid, integer, uuid) to authenticated;
grant execute on function public.auction_leave(uuid) to authenticated;
grant execute on function public.auction_admin_pause(uuid) to authenticated;
grant execute on function public.auction_admin_resume(uuid) to authenticated;
grant execute on function public.auction_admin_exclude(uuid, uuid) to authenticated;
grant execute on function public.auction_admin_cancel(uuid, text) to authenticated;
grant execute on function public.auction_admin_validate(uuid) to authenticated;
grant execute on function public.auction_admin_reject(uuid, text) to authenticated;
grant execute on function public.auction_admin_repeat(uuid, timestamptz) to authenticated;

-- Realtime: aggiunge le tabelle se non sono già nella pubblicazione.
do $$
declare v_table text;
begin
  foreach v_table in array array[
    'auctions','auction_participants','auction_presence','auction_bids','auction_events'
  ] loop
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
