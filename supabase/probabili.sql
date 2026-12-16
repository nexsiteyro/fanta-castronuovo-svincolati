-- FANTA CASTRONUOVO - Probabili a categorie PRIVATO, senza indice numerico
-- Solo correzione manuale di categoria per la prossima giornata (ultimo stato, storage
-- leggero). Lettura: SOLO giocatori della propria rosa (RLS), Super Admin
-- vista gestione. Scrittura: solo Super Admin.
create table if not exists public.lineup_status (
  player_key text primary key,
  roster_name text not null,
  status text not null check (status in ('titolare','ballottaggio','panchina','indisponibile')),
  source_name text not null default '',
  source_url text not null default '',
  reason text not null default '',
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.lineup_status enable row level security;
revoke all on public.lineup_status from anon;
grant select, insert, update, delete on public.lineup_status to authenticated;
grant select, insert, update, delete on public.lineup_status to service_role;
drop policy if exists lineup_select_own on public.lineup_status;
create policy lineup_select_own on public.lineup_status
  for select to authenticated
  using (
    public.is_super_admin()
    or exists (
      select 1 from public.roster_players rp
      where rp.profile_id = auth.uid()
        and lower(btrim(rp.name)) = lower(btrim(public.lineup_status.roster_name))
    )
  );
drop policy if exists lineup_write_super on public.lineup_status;
create policy lineup_write_super on public.lineup_status
  for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());
do $$
begin
  if not exists (select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='lineup_status') then
    alter publication supabase_realtime add table public.lineup_status;
  end if;
end;
$$;
