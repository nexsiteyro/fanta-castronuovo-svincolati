-- FANTA CASTRONUOVO - Valutatore scambi v2 (rest of season)
-- Storage leggero: solo fattori numerici compatti per i 200 giocatori in
-- rosa, aggiornati in place. Nessun articolo/HTML/immagine, nessuno
-- storico: data_sync_log conserva solo le ultime 20 sincronizzazioni
-- (cleanup nella Edge Function trade-factors-sync).
-- Esegui DOPO schema.sql, policies.sql e rose-scambi.sql. Idempotente.

create table if not exists public.roster_player_factors (
  player_key text primary key,              -- nome rosa normalizzato
  roster_name text not null,
  matched_name text not null default '',
  club text not null default '',
  mp smallint not null default 0,
  starts smallint not null default 0,
  minutes smallint not null default 0,
  goals smallint not null default 0,
  assists smallint not null default 0,
  yellow smallint not null default 0,
  red smallint not null default 0,
  clean_sheets smallint not null default 0,
  saves smallint not null default 0,
  goals_against smallint not null default 0,
  team_gf_pg numeric(4,2) not null default 0,
  team_ga_pg numeric(4,2) not null default 0,
  rest_ease numeric(5,3) not null default 0,
  next_ease numeric(5,3) not null default 0,
  next_fixtures text not null default '',   -- "Como (C) 20/12; ..." max 5
  stats_present boolean not null default true,
  source_name text not null default '',
  source_url text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.player_availability (
  player_key text primary key,
  roster_name text not null,
  status text not null default 'ok'
    check (status in ('ok','dubbio','out','squalificato')),
  missed_rounds numeric(4,1) not null default 0 check (missed_rounds >= 0),
  return_label text not null default '',
  note text not null default '',
  risk_level text not null default 'dati_insufficienti'
    check (risk_level in ('basso','moderato','alto','dati_insufficienti')),
  risk_note text not null default '',
  source_name text not null default '',
  source_url text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.data_sync_log (
  id bigint generated always as identity primary key,
  kind text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);

alter table public.roster_player_factors enable row level security;
alter table public.player_availability enable row level security;
alter table public.data_sync_log enable row level security;

revoke all on public.roster_player_factors, public.player_availability,
  public.data_sync_log from anon;
grant select, insert, update, delete on public.roster_player_factors,
  public.player_availability to authenticated;
grant select on public.data_sync_log to authenticated;
grant select, insert, update, delete on public.roster_player_factors,
  public.player_availability, public.data_sync_log to service_role;

drop policy if exists factors_select_active on public.roster_player_factors;
create policy factors_select_active on public.roster_player_factors
  for select to authenticated using (public.is_active_user());
drop policy if exists factors_write_super on public.roster_player_factors;
create policy factors_write_super on public.roster_player_factors
  for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists availability_select_active on public.player_availability;
create policy availability_select_active on public.player_availability
  for select to authenticated using (public.is_active_user());
drop policy if exists availability_write_super on public.player_availability;
create policy availability_write_super on public.player_availability
  for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

drop policy if exists sync_log_select_active on public.data_sync_log;
create policy sync_log_select_active on public.data_sync_log
  for select to authenticated using (public.is_active_user());

do $$
declare t text;
begin
  foreach t in array array['roster_player_factors','player_availability']
  loop
    if not exists (select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
