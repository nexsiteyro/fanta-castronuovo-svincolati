// Configurazione pubblica del portale FANTA CASTRONUOVO.
// Inserisci SOLO l'URL del progetto Supabase e la chiave anon / publishable.
// NON inserire MAI la chiave service_role in questo file o nel repository.
window.FANTA_CONFIG = {
  SUPABASE_URL: "https://epjtumsfjqtubhunoani.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_RAQS8C_Ep9FCihS1dEMqYQ_YbWQbPLb",

  // Dominio usato per convertire lo username (nome squadra) in email
  // sintetica richiesta da Supabase Auth.
  // Esempio: "LELE MOSINA FC" -> "lele.mosina.fc@teams.fantacastronuovo.it"
  // Deve restare identico in supabase/functions/admin-teams/index.ts
  // (variabile TEAM_EMAIL_DOMAIN) e nelle istruzioni del README.
  TEAM_EMAIL_DOMAIN: "teams.fantacastronuovo.it"
};
