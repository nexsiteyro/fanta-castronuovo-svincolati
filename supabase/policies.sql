-- FANTA CASTRONUOVO - Portale Mercato Svincolati
-- Row Level Security. Esegui DOPO schema.sql in Supabase > SQL Editor.
-- I permessi sono verificati lato backend: il frontend non e una barriera.
-- La chiave service_role bypassa RLS e va usata SOLO nell'Edge Function.

-- ------------------------------------------------------------ helper sicuri
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active = true
  );
$$;

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and active = true and role = 'super_admin'
  );
$$;

create or replace function public.market_is_open()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select is_open from public.market_settings where id = 1), false);
$$;

revoke all on function public.is_active_user() from public, anon;
revoke all on function public.is_super_admin() from public, anon;
revoke all on function public.market_is_open() from public, anon;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.is_super_admin() to authenticated;
grant execute on function public.market_is_open() to authenticated;

-- ------------------------------------------------------------------- grants
-- Privilegi di tabella minimi per gli utenti autenticati; le policy sotto
-- restringono righe e operazioni. Nessun accesso anonimo ai dati.
revoke all on public.profiles, public.players, public.interests,
  public.market_settings, public.activity_logs from anon;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.players to authenticated;
grant select, insert, delete on public.interests to authenticated;
grant select, update on public.market_settings to authenticated;
grant select on public.activity_logs to authenticated;

-- ---------------------------------------------------------------------- RLS
alter table public.profiles enable row level security;
alter table public.players enable row level security;
alter table public.interests enable row level security;
alter table public.market_settings enable row level security;
alter table public.activity_logs enable row level security;

-- profiles: gli utenti attivi vedono le squadre (serve per mostrare chi e
-- interessato); ognuno puo sempre leggere il proprio profilo, anche se
-- disattivato, cosi il frontend puo mostrare il messaggio e fare logout; solo il Super Admin puo creare/modificare/eliminare profili
-- dal client. La creazione account reale avviene nell'Edge Function.
drop policy if exists profiles_select_active on public.profiles;
create policy profiles_select_active on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_active_user());

drop policy if exists profiles_insert_super on public.profiles;
create policy profiles_insert_super on public.profiles
  for insert to authenticated
  with check (public.is_super_admin());

drop policy if exists profiles_update_super on public.profiles;
create policy profiles_update_super on public.profiles
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists profiles_delete_super on public.profiles;
create policy profiles_delete_super on public.profiles
  for delete to authenticated
  using (public.is_super_admin());

-- players: lettura per utenti attivi, scrittura solo Super Admin.
drop policy if exists players_select_active on public.players;
create policy players_select_active on public.players
  for select to authenticated
  using (public.is_active_user());

drop policy if exists players_insert_super on public.players;
create policy players_insert_super on public.players
  for insert to authenticated
  with check (public.is_super_admin());

drop policy if exists players_update_super on public.players;
create policy players_update_super on public.players
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists players_delete_super on public.players;
create policy players_delete_super on public.players
  for delete to authenticated
  using (public.is_super_admin());

-- interests: lettura per utenti attivi (trasparenza tra squadre).
-- Inserimento/rimozione: solo i propri interessi, solo a mercato aperto.
-- Il Super Admin puo eliminare tutti gli interessi per il reset.
drop policy if exists interests_select_active on public.interests;
create policy interests_select_active on public.interests
  for select to authenticated
  using (public.is_active_user());

drop policy if exists interests_insert_own_open on public.interests;
create policy interests_insert_own_open on public.interests
  for insert to authenticated
  with check (
    admin_id = auth.uid()
    and public.is_active_user()
    and public.market_is_open()
  );

drop policy if exists interests_delete_own_open_or_super on public.interests;
create policy interests_delete_own_open_or_super on public.interests
  for delete to authenticated
  using (
    public.is_super_admin()
    or (
      admin_id = auth.uid()
      and public.is_active_user()
      and public.market_is_open()
    )
  );

-- Nessuna policy di update sugli interessi: si manifesta o si ritira.

-- market_settings: lettura per utenti attivi, modifica solo Super Admin.
drop policy if exists market_select_active on public.market_settings;
create policy market_select_active on public.market_settings
  for select to authenticated
  using (public.is_active_user());

drop policy if exists market_update_super on public.market_settings;
create policy market_update_super on public.market_settings
  for update to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin() and id = 1);

-- activity_logs: registro accessi/azioni leggibile SOLO dal Super Admin.
-- Le squadre generano log tramite trigger/log_login security definer ma
-- non possono leggerli. Nessun insert/update/delete diretto dal client.
drop policy if exists activity_select_active on public.activity_logs;
drop policy if exists activity_select_super_admin on public.activity_logs;
create policy activity_select_super_admin on public.activity_logs
  for select to authenticated
  using (public.is_super_admin());
