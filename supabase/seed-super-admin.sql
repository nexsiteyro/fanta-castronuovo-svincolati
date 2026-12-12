-- Creazione profilo Super Admin.
--
-- PRIMA crea l'utente in Supabase > Authentication > Users > Add user:
--   Email:    <slug-nome-super-admin>@teams.fantacastronuovo.it
--             Esempio nome "SUPER ADMIN FC" -> super.admin.fc@teams.fantacastronuovo.it
--             (slug: minuscolo, accenti rimossi, non alfanumerici -> punto)
--   Password: nome esatto del Super Admin, maiuscole incluse.
--             Esempio: SUPER ADMIN FC
--   Auto Confirm User: attivo.
--
-- POI copia l'UUID dell'utente appena creato e sostituisci i segnaposto
-- qui sotto. Esegui una sola volta in Supabase > SQL Editor.

insert into public.profiles (id, username, team_name, role, active)
values (
  'INSERISCI-UUID-UTENTE-AUTH',
  'INSERISCI NOME SUPER ADMIN',
  'INSERISCI NOME SUPER ADMIN',
  'super_admin',
  true
)
on conflict (id) do update
set username = excluded.username,
    team_name = excluded.team_name,
    role = 'super_admin',
    active = true;
