// Inizializzazione Supabase e helper di conversione username -> email.
// La libreria Supabase JS v2 e caricata da CDN in index.html prima di
// config.js, supabase.js e script.js.
(function () {
  "use strict";

  var cfg = window.FANTA_CONFIG || {};

  function isConfigured() {
    return Boolean(
      cfg.SUPABASE_URL &&
      cfg.SUPABASE_ANON_KEY &&
      cfg.SUPABASE_URL.indexOf("INSERISCI") === -1 &&
      cfg.SUPABASE_ANON_KEY.indexOf("INSERISCI") === -1
    );
  }

  // Normalizzazione deterministica, identica nell'Edge Function:
  // NFD, rimozione accenti, minuscolo, sequenze non alfanumeriche -> punto,
  // rimozione dei punti iniziali/finali.
  function slugifyTeamName(teamName) {
    return String(teamName || "")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ".")
      .replace(/^\.+|\.+$/g, "");
  }

  function teamNameToEmail(teamName) {
    var slug = slugifyTeamName(teamName);
    var domain = cfg.TEAM_EMAIL_DOMAIN || "teams.fantacastronuovo.it";
    return slug ? slug + "@" + domain : "";
  }

  var client = null;
  if (isConfigured() && window.supabase && window.supabase.createClient) {
    client = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    });
  }

  window.FantaSupabase = {
    client: client,
    config: cfg,
    isConfigured: isConfigured,
    slugifyTeamName: slugifyTeamName,
    teamNameToEmail: teamNameToEmail
  };
})();
