-- FANTA CASTRONUOVO - Portale Mercato Svincolati
-- Schema database Supabase PostgreSQL.
-- Esegui questo file per primo in Supabase > SQL Editor,
-- poi esegui policies.sql.
-- Nessun dato fittizio: vengono create solo le tabelle e la riga
-- singola delle impostazioni mercato (chiuso di default).

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  team_name text not null unique,
  role text not null default 'admin' check (role in ('super_admin', 'admin')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ----------------------------------------------------------------- players
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  role text not null check (role in ('P', 'D', 'C', 'A')),
  team text not null check (btrim(team) <> ''),
  quotation numeric(10, 2) not null default 0 check (quotation >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Evita duplicati con stesso nome e stessa squadra di provenienza,
-- senza distinzione tra maiuscole/minuscole.
create unique index if not exists players_name_team_unique_idx
  on public.players (lower(btrim(name)), lower(btrim(team)));
create index if not exists players_role_idx on public.players (role);
create index if not exists players_name_idx on public.players (lower(name));

-- --------------------------------------------------------------- interests
create table if not exists public.interests (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references public.players (id) on delete cascade,
  admin_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint interests_player_admin_unique unique (player_id, admin_id)
);
create index if not exists interests_player_idx on public.interests (player_id);
create index if not exists interests_admin_idx on public.interests (admin_id);

-- ----------------------------------------------------------- market settings
create table if not exists public.market_settings (
  id integer primary key check (id = 1),
  is_open boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);

insert into public.market_settings (id, is_open)
values (1, false)
on conflict (id) do nothing;

-- ------------------------------------------------------------- activity logs
create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles (id) on delete set null,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists activity_logs_created_idx
  on public.activity_logs (created_at desc);

-- ------------------------------------------------------------ updated_at
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists players_set_updated_at on public.players;
create trigger players_set_updated_at
  before update on public.players
  for each row execute function public.set_updated_at();

drop trigger if exists market_settings_set_updated_at on public.market_settings;
create trigger market_settings_set_updated_at
  before update on public.market_settings
  for each row execute function public.set_updated_at();

-- --------------------------------------------------------- activity logging
-- Funzione interna security definer: i client NON possono inserire
-- direttamente in activity_logs (nessuna policy di insert in policies.sql).
create or replace function public.log_activity(
  p_user_id uuid,
  p_action text,
  p_message text,
  p_details jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Durante eliminazioni a cascata il profilo puo non esistere piu:
  -- in quel caso registra l'attivita senza user_id invece di fallire per FK.
  if p_user_id is not null and not exists (
    select 1 from public.profiles where id = p_user_id
  ) then
    p_user_id := null;
  end if;
  insert into public.activity_logs (user_id, action, details)
  values (
    p_user_id,
    p_action,
    coalesce(p_details, '{}'::jsonb) || jsonb_build_object('message', p_message)
  );
end;
$$;
revoke all on function public.log_activity(uuid, text, text, jsonb) from public, anon, authenticated;

create or replace function public.actor_team_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select team_name from public.profiles where id = p_user_id),
    'Super Admin'
  );
$$;
revoke all on function public.actor_team_name(uuid) from public, anon, authenticated;

-- Trigger giocatori
create or replace function public.log_player_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_name text := coalesce(new.name, old.name);
  v_team text := coalesce(new.team, old.team);
begin
  if tg_op = 'INSERT' then
    perform public.log_activity(v_actor, 'player_created',
      public.actor_team_name(v_actor) || ' ha inserito ' || v_name || ' (' || v_team || ')',
      jsonb_build_object('player_id', new.id, 'player_name', new.name, 'team', new.team));
    return new;
  elsif tg_op = 'UPDATE' then
    perform public.log_activity(v_actor, 'player_updated',
      public.actor_team_name(v_actor) || ' ha modificato ' || v_name || ' (' || v_team || ')',
      jsonb_build_object('player_id', new.id, 'player_name', new.name, 'team', new.team));
    return new;
  else
    perform public.log_activity(v_actor, 'player_deleted',
      public.actor_team_name(v_actor) || ' ha eliminato ' || v_name || ' (' || v_team || ')',
      jsonb_build_object('player_id', old.id, 'player_name', old.name, 'team', old.team));
    return old;
  end if;
end;
$$;
revoke all on function public.log_player_change() from public, anon, authenticated;

drop trigger if exists players_activity_log on public.players;
create trigger players_activity_log
  after insert or update or delete on public.players
  for each row execute function public.log_player_change();

-- Trigger interessi
create or replace function public.log_interest_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_player_name text;
  v_admin_id uuid := coalesce(new.admin_id, old.admin_id);
  v_player_id uuid := coalesce(new.player_id, old.player_id);
begin
  select name into v_player_name from public.players where id = v_player_id;
  if tg_op = 'INSERT' then
    perform public.log_activity(v_admin_id, 'interest_added',
      public.actor_team_name(v_admin_id) || ' ha manifestato interesse per ' || coalesce(v_player_name, 'un giocatore'),
      jsonb_build_object('player_id', v_player_id, 'player_name', v_player_name));
    return new;
  else
    -- In caso di eliminazione a cascata del giocatore, il nome puo mancare.
    perform public.log_activity(v_admin_id, 'interest_removed',
      public.actor_team_name(v_admin_id) || ' ha ritirato l''interesse per ' || coalesce(v_player_name, 'un giocatore'),
      jsonb_build_object('player_id', v_player_id, 'player_name', v_player_name));
    return old;
  end if;
end;
$$;
revoke all on function public.log_interest_change() from public, anon, authenticated;

drop trigger if exists interests_activity_log on public.interests;
create trigger interests_activity_log
  after insert or delete on public.interests
  for each row execute function public.log_interest_change();

-- Trigger mercato (solo quando cambia davvero lo stato)
create or replace function public.log_market_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.is_open is distinct from new.is_open then
    perform public.log_activity(coalesce(new.updated_by, auth.uid()),
      case when new.is_open then 'market_opened' else 'market_closed' end,
      public.actor_team_name(coalesce(new.updated_by, auth.uid())) ||
        case when new.is_open then ' ha aperto il mercato' else ' ha chiuso il mercato' end,
      jsonb_build_object('is_open', new.is_open));
  end if;
  return new;
end;
$$;
revoke all on function public.log_market_change() from public, anon, authenticated;

drop trigger if exists market_settings_activity_log on public.market_settings;
create trigger market_settings_activity_log
  after update on public.market_settings
  for each row execute function public.log_market_change();

-- Trigger profili/squadre
create or replace function public.log_profile_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
begin
  if tg_op = 'INSERT' then
    perform public.log_activity(v_actor, 'team_created',
      'Account creato per ' || new.team_name,
      jsonb_build_object('profile_id', new.id, 'team_name', new.team_name, 'role', new.role));
    return new;
  elsif tg_op = 'UPDATE' then
    if old.team_name is distinct from new.team_name then
      perform public.log_activity(v_actor, 'team_renamed',
        'Squadra rinominata da ' || old.team_name || ' a ' || new.team_name,
        jsonb_build_object('profile_id', new.id, 'old_team_name', old.team_name, 'team_name', new.team_name));
    elsif old.active is distinct from new.active then
      perform public.log_activity(v_actor,
        case when new.active then 'team_reactivated' else 'team_deactivated' end,
        new.team_name || case when new.active then ' e stata riattivata' else ' e stata disattivata' end,
        jsonb_build_object('profile_id', new.id, 'team_name', new.team_name, 'active', new.active));
    end if;
    return new;
  else
    perform public.log_activity(v_actor, 'team_deleted',
      'Account eliminato per ' || old.team_name,
      jsonb_build_object('profile_id', old.id, 'team_name', old.team_name));
    return old;
  end if;
end;
$$;
revoke all on function public.log_profile_change() from public, anon, authenticated;

drop trigger if exists profiles_activity_log on public.profiles;
create trigger profiles_activity_log
  after insert or update or delete on public.profiles
  for each row execute function public.log_profile_change();

-- RPC per registrare l'accesso dell'utente autenticato attivo.
create or replace function public.log_login()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Non autenticato';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found or not v_profile.active then
    raise exception 'Account non attivo';
  end if;
  perform public.log_activity(auth.uid(), 'login',
    v_profile.team_name || ' ha effettuato l''accesso',
    jsonb_build_object('team_name', v_profile.team_name, 'role', v_profile.role));
end;
$$;
revoke all on function public.log_login() from public, anon;
grant select, insert, update, delete on public.profiles, public.players, public.interests, public.market_settings, public.activity_logs to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.log_login() to authenticated;

-- --------------------------------------------------------------- Realtime
-- Aggiunge le tabelle alla pubblicazione Realtime se non gia presenti.
do $$
declare
  t text;
begin
  foreach t in array array['interests', 'players', 'market_settings', 'activity_logs', 'profiles']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
