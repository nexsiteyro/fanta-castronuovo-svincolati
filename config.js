// Configurazione pubblica del portale FANTA CASTRONUOVO.
// Inserisci SOLO l'URL del progetto Supabase e la chiave anon / publishable.
// NON inserire MAI la chiave service_role in questo file o nel repository.
window.FANTA_CONFIG = {
  SUPABASE_URL: "https://epjtumsfjqtubhunoani.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_RAQS8C_Ep9FCihS1dEMqYQ_YbWQbPLb",

  // Dominio usato per convertire lo username (nome squadra) in email
  // sintetica richiesta da Supabase Auth.
  // Esempio: "MESSI MALEN FC" -> "messi.malen.fc@teams.fantacastronuovo.it"
  // Deve restare identico in supabase/functions/admin-teams/index.ts
  // (variabile TEAM_EMAIL_DOMAIN) e nelle istruzioni del README.
  TEAM_EMAIL_DOMAIN: "teams.fantacastronuovo.it",

  // Chiave PUBBLICA VAPID per le notifiche push (PWA v41).
  // È pubblica e può stare nel frontend. La chiave PRIVATA va solo nei
  // secret della Edge Function push-sender, mai in questo file.
  vapidPublicKey: "BK2P5gUtFbjpkBHdY87BrirNxcM2VZgGAXvbv9yKk4218J9fCq17DSR7q2o7CwZ_tjcjBQVZAiMxvLzdTBgHmiM"
};
