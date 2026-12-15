-- PORTALE INTERATTIVO FANTA CASTRONUOVO
-- Registro accessi/azioni: lettura solo SUPER ADMIN.
-- Le squadre continuano a generare log tramite trigger e log_login()
-- security definer, ma non possono leggere activity_logs.
-- Nessun log viene cancellato da questa migration.

alter table public.activity_logs enable row level security;

revoke all on public.activity_logs from anon;
grant select on public.activity_logs to authenticated;

drop policy if exists activity_select_active on public.activity_logs;
drop policy if exists activity_select_super_admin on public.activity_logs;

create policy activity_select_super_admin
  on public.activity_logs
  for select
  to authenticated
  using (public.is_super_admin());

-- Nessuna policy INSERT/UPDATE/DELETE per authenticated:
-- scrivono solo trigger, funzioni security definer e service_role.
