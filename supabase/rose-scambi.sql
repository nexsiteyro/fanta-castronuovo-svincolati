-- FANTA CASTRONUOVO - Rose squadre per il Valutatore scambi
-- Esegui DOPO schema.sql e policies.sql (servono le funzioni
-- is_active_user() e is_super_admin()).
-- Idempotente: puo essere rieseguito senza duplicare tabelle o policy.
-- Nessun dato viene inserito: le rose arrivano solo dall'importazione
-- CSV del Super Admin nel Pannello Super Admin.

-- ------------------------------------------------------------ roster players
create table if not exists public.roster_players (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  role text not null check (role in ('P', 'D', 'C', 'A')),
  club text not null default '',
  quotation numeric(10, 2) not null default 0 check (quotation >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists roster_players_profile_idx
  on public.roster_players (profile_id);
create unique index if not exists roster_players_profile_name_unique_idx
  on public.roster_players (profile_id, lower(btrim(name)));

-- -------------------------------------------------------------- team credits
create table if not exists public.team_credits (
  profile_id uuid primary key references public.profiles (id) on delete cascade,
  credits numeric(10, 2) not null default 0 check (credits >= 0),
  updated_at timestamptz not null default now()
);

drop trigger if exists roster_players_set_updated_at on public.roster_players;
create trigger roster_players_set_updated_at
  before update on public.roster_players
  for each row execute function public.set_updated_at();

drop trigger if exists team_credits_set_updated_at on public.team_credits;
create trigger team_credits_set_updated_at
  before update on public.team_credits
  for each row execute function public.set_updated_at();

-- --------------------------------------------------------------------- RLS
alter table public.roster_players enable row level security;
alter table public.team_credits enable row level security;

revoke all on public.roster_players, public.team_credits from anon;
grant select, insert, update, delete on public.roster_players to authenticated;
grant select, insert, update, delete on public.team_credits to authenticated;
grant select, insert, update, delete on public.roster_players, public.team_credits to service_role;

-- roster_players: lettura per utenti attivi (serve al valutatore di ogni
-- squadra), scrittura solo Super Admin (importazione CSV).
drop policy if exists roster_players_select_active on public.roster_players;
create policy roster_players_select_active on public.roster_players
  for select to authenticated
  using (public.is_active_user());
drop policy if exists roster_players_insert_super on public.roster_players;
create policy roster_players_insert_super on public.roster_players
  for insert to authenticated
  with check (public.is_super_admin());
drop policy if exists roster_players_update_super on public.roster_players;
create policy roster_players_update_super on public.roster_players
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());
drop policy if exists roster_players_delete_super on public.roster_players;
create policy roster_players_delete_super on public.roster_players
  for delete to authenticated
  using (public.is_super_admin());

-- team_credits: stessa regola delle rose.
drop policy if exists team_credits_select_active on public.team_credits;
create policy team_credits_select_active on public.team_credits
  for select to authenticated
  using (public.is_active_user());
drop policy if exists team_credits_insert_super on public.team_credits;
create policy team_credits_insert_super on public.team_credits
  for insert to authenticated
  with check (public.is_super_admin());
drop policy if exists team_credits_update_super on public.team_credits;
create policy team_credits_update_super on public.team_credits
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());
drop policy if exists team_credits_delete_super on public.team_credits;
create policy team_credits_delete_super on public.team_credits
  for delete to authenticated
  using (public.is_super_admin());

-- ------------------------------------------------- importazione atomica CSV
-- Sostituisce integralmente le rose in un'unica transazione: se una riga
-- non e valida, non viene importato nulla. Solo Super Admin.
-- p_players: [{"profile_id": uuid, "name": text, "role": "P|D|C|A",
--              "club": text, "quotation": numeric}, ...]
-- p_credits: [{"profile_id": uuid, "credits": numeric}, ...]
--            Se vuoto, i crediti residui gia salvati restano invariati.
create or replace function public.import_rosters(
  p_players jsonb,
  p_credits jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_players integer;
  v_credits integer := 0;
begin
  if not public.is_super_admin() then
    raise exception 'Solo il Super Admin puo importare le rose';
  end if;
  if p_players is null or jsonb_typeof(p_players) <> 'array'
     or jsonb_array_length(p_players) = 0 then
    raise exception 'Nessun giocatore da importare';
  end if;
  if p_credits is not null and jsonb_typeof(p_credits) <> 'array' then
    raise exception 'Formato crediti non valido';
  end if;

  delete from public.roster_players;

  insert into public.roster_players (profile_id, name, role, club, quotation)
  select
    (item ->> 'profile_id')::uuid,
    btrim(item ->> 'name'),
    upper(btrim(item ->> 'role')),
    coalesce(btrim(item ->> 'club'), ''),
    (item ->> 'quotation')::numeric
  from jsonb_array_elements(p_players) as item;
  get diagnostics v_players = row_count;

  if p_credits is not null and jsonb_array_length(p_credits) > 0 then
    insert into public.team_credits (profile_id, credits)
    select (item ->> 'profile_id')::uuid, (item ->> 'credits')::numeric
    from jsonb_array_elements(p_credits) as item
    on conflict (profile_id) do update
      set credits = excluded.credits, updated_at = now();
    get diagnostics v_credits = row_count;
  end if;

  perform public.log_activity(auth.uid(), 'rosters_imported',
    public.actor_team_name(auth.uid()) || ' ha importato le rose (' ||
      v_players || ' giocatori)',
    jsonb_build_object('players', v_players, 'credits_updated', v_credits));

  return jsonb_build_object('players', v_players, 'credits_updated', v_credits);
end;
$$;
revoke all on function public.import_rosters(jsonb, jsonb) from public, anon;
grant execute on function public.import_rosters(jsonb, jsonb) to authenticated;

-- --------------------------------------------------------------- Realtime
do $$
declare
  t text;
begin
  foreach t in array array['roster_players', 'team_credits']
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
