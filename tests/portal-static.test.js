"use strict";
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
let passed = 0;
function check(label, condition) {
  if (!condition) throw new Error("FAIL: " + label);
  passed++;
  console.log("ok - " + label);
}
const pages = ["index.html", "dashboard.html", "svincolati.html", "classifica.html",
  "aste.html", "acquisti.html", "scambi.html", "comparatore.html", "analisi-squadra.html", "probabili.html", "formazione.html", "admin.html", "notifiche.html"];
for (const page of pages) {
  const html = read(page);
  check(page + " title portal name", html.includes("<title>PORTALE INTERATTIVO FANTA CASTRONUOVO |"));
  check(page + " pwa head", html.includes('<link rel="manifest" href="manifest.webmanifest">') &&
    html.includes('<meta name="theme-color" content="#04193a">') &&
    html.includes('<link rel="apple-touch-icon" href="../FANTA-CASTRONUOVO/assets/img/logo.png" sizes="180x180">') && html.includes('<meta name="apple-mobile-web-app-title" content="Portale Interattivo FANTA CASTRONUOVO">') && html.includes('<meta name="application-name" content="Portale Interattivo FANTA CASTRONUOVO">') &&
    html.includes('<meta name="apple-mobile-web-app-capable" content="yes">'));
  if (page === "scambi.html") {
    check(page + " redirects to FantaGOAT", html.includes('content="0; url=https://app.fantagoat.it/scambi"') &&
      html.includes('window.location.replace("https://app.fantagoat.it/scambi")') &&
      html.includes('href="https://app.fantagoat.it/scambi"'));
    check(page + " no internal evaluator or iframe", !html.includes('id="trade-app"') &&
      !/<iframe/i.test(html) && !html.includes("script.js"));
    continue;
  }
  if (page === "probabili.html" || page === "formazione.html") {
    check(page + " redirects to analisi squadra", html.includes('content="0; url=analisi-squadra.html?v=53"') &&
      html.includes('window.location.replace("analisi-squadra.html?v=53")') &&
      html.includes('href="analisi-squadra.html?v=53"'));
    check(page + " no old internal content or script", !html.includes('id="lineup-groups"') &&
      !html.includes('id="formation-best"') && !html.includes("script.js"));
    continue;
  }
  check(page + " cache busting", html.includes("style.css?v=53") && html.includes("script.js?v=53"));
  check(page + " portal favicon", html.includes('href="assets/portale-interattivo-icon.svg?v=53"'));
  check(page + " no official-site image", !html.includes("raw.githubusercontent.com/nexsiteyro/FANTA-CASTRONUOVO"));
  if (page === "index.html") {
    check(page + " full portal image", html.includes('class="login-logo" src="assets/portale-interattivo.svg?v=53"'));
  } else {
    check(page + " header portal image", html.includes('class="brand-logo" src="assets/portale-interattivo-icon.svg?v=53"'));
    check(page + " footer portal image", html.includes('class="footer-logo" src="assets/portale-interattivo.svg?v=53"'));
  }
  if (page !== "index.html") {
    check(page + " header portal name", html.includes("PORTALE INTERATTIVO") && html.includes("FANTA CASTRONUOVO"));
    check(page + " system badge", html.includes('id="system-status-badge"') && html.includes("Connessione"));
    check(page + " no prominent market badge", !html.includes('id="market-badge"') && !html.includes("Mercato: APERTO"));
    check(page + " home link cache-busted", html.includes('href="dashboard.html?v=53"') &&
      !html.includes('href="dashboard.html"'));
    for (const label of ["Home", "Svincolati", "Classifica interessi", "Aste", "Valutatore scambi ↗",
      "Acquisti", "Comparatore", "Analisi avanzata squadra", "Notifiche", "Pannello Super Admin"]) {
      check(page + " nav " + label, html.includes('aria-label="' + label + '"'));
    }
  }
}
for (const asset of ["assets/portale-interattivo.svg", "assets/portale-interattivo-icon.svg"]) {
  const svg = read(asset);
  check(asset + " embeds optimized jpeg", svg.startsWith("<svg ") &&
    svg.includes("data:image/jpeg;base64,") && svg.length > 50000);
}
const home = read("dashboard.html");
for (const text of ['id="home-greeting"', "Mercato", "Strumenti squadra", "Svincolati",
  "Classifica interessi", "Aste", "Acquisti", "Immagine interessi", "Valutatore scambi",
  "Analisi squadra", 'id="home-admin-section"',
  'id="home-activity-list"', 'id="stat-market-state"', 'id="stat-my-purchases"', 'id="stat-next-auction"']) {
  check("home contains " + text, home.includes(text));
}
check("home admin section hidden by default", /id="home-admin-section"[^>]*hidden/.test(home));
const probabili = read("probabili.html");
const analisi = read("analisi-squadra.html");
check("analisi replaces old sections", analisi.includes("<h2>Analisi avanzata squadra</h2>") &&
  !analisi.includes('id="lineup-groups"') && !analisi.includes('id="lineup-editor"') &&
  !analisi.includes('id="formation-best"') && !analisi.includes("Copia formazione"));
const comparatore = read("comparatore.html");
for (const text of ["<h2>Comparatore</h2>", 'id="comparator-player-a"', 'id="comparator-player-b"',
  'data-comparator-status="roster"', 'data-comparator-status="free"', 'data-comparator-role="P"',
  'id="comparator-swap-button"', 'id="comparator-reset-button"', 'id="comparator-copy-button"',
  "https://www.fantacalcio.it/comparatore/"]) {
  check("comparatore contains " + text, comparatore.includes(text));
}
check("comparatore no iframe", !/<iframe/i.test(comparatore));
check("comparator nav after trades", home.indexOf('aria-label="Valutatore scambi ↗"') <
  home.indexOf('aria-label="Comparatore"') && home.indexOf('aria-label="Comparatore"') <
  home.indexOf('aria-label="Analisi avanzata squadra"'));
check("home listone update notice", home.includes("Nuovo nel listone") && home.includes("31/12/2026") && home.includes("Andrè") && home.includes("Napoli"));
check("home comparator card", home.includes('href="comparatore.html?v=53">') && home.includes("<strong>Comparatore</strong>"));
check("home trades card external FantaGOAT", home.includes('href="https://app.fantagoat.it/scambi" target="_blank" rel="noopener noreferrer">') && home.includes("<strong>Valutatore scambi ↗</strong>") &&
  home.includes("Servizio esterno FantaGOAT") && !home.includes("Confronta giocatori e crediti"));
for (const page of pages.filter((name) => !["index.html", "scambi.html", "probabili.html", "formazione.html"].includes(name))) {
  const html = read(page);
  check(page + " trades nav external FantaGOAT", html.includes('href="https://app.fantagoat.it/scambi" target="_blank" rel="noopener noreferrer" aria-label="Valutatore scambi ↗">') &&
    !html.includes('href="scambi.html'));
}
check("script no internal trades page file", !read("script.js").includes('trades: "scambi.html'));
const formazione = read("formazione.html");
check("formazione redirects only", formazione.includes("analisi-squadra.html?v=53") &&
  !formazione.includes('id="formation-best"'));
const script = read("script.js");
check("home url cache-busted", script.includes('const HOME_URL = "dashboard.html?v=53"') &&
  script.includes("dashboard: HOME_URL"));
check("login/admin redirects cache-busted",
  (script.match(/window\.location\.replace\(HOME_URL\)/g) || []).length === 2 &&
  !script.includes('window.location.replace("dashboard.html")'));
check("home fallback/link normalization cache-busted",
  script.includes("PAGE_FILES[name] || HOME_URL") &&
  script.includes("link.href = HOME_URL"));
check("system ok discreet label", script.includes('ok: "Online"') && !script.includes("Sistema operativo funzionante"));
check("system error label", script.includes('error: "Sistema non disponibile"'));
check("activity query only super admin", script.includes("const activityQuery = isSuperAdmin()"));
check("activity realtime only super admin", script.includes('if (isSuperAdmin()) tables.push("activity_logs")'));
check("analisi render only", script.includes("function renderAnalisiSquadra()") &&
  !script.includes("function renderProbabili()") &&
  !script.includes("function renderFormazione()") &&
  !script.includes("async function copyFormationSummary()"));
check("image header portal name", script.includes("PORTALE INTERATTIVO FANTA CASTRONUOVO"));
const migration = read("supabase/registro-solo-super-admin.sql");
check("RLS migration super admin only", migration.includes("activity_select_super_admin") &&
  migration.includes("using (public.is_super_admin())") &&
  migration.includes("revoke all on public.activity_logs from anon"));
const policies = read("supabase/policies.sql");
check("base policies super admin only", policies.includes("activity_select_super_admin") &&
  !policies.includes("create policy activity_select_active"));

const index = read("index.html");
const admin = read("admin.html");
const readme = read("README.md");
const adminTeams = read("supabase/functions/admin-teams/index.ts");
check("login numeric password hint", index.includes("Password: codice numerico personale"));
check("admin numeric password hint", admin.includes("password numerica di 6 cifre"));
check("no username-equals-password text", ![index, admin, script, readme, adminTeams].some((text) =>
  /Username e password coincid|password = nome squadra|username=password/i.test(text)));
check("admin teams generates numeric password", adminTeams.includes("function generateNumericPassword()") &&
  adminTeams.includes("generated_password: generatedPassword"));
check("rename preserves password", !adminTeams.includes("password: newName"));

const aste = read("aste.html");
for (const text of ["<h2>Aste</h2>", "Vai ad Acquisti",
  "Programmazione aste", 'id="auction-room"', 'id="auction-open-list"',
  'id="auction-auto-toggle"', 'id="purchase-limit-banner"', "01/01/2027",
  "massimo <strong>6 acquisti</strong>", "a 6/6 non potrà più manifestare interessi",
  "da venerdì 08/01/2027 alle 21:00 nei giorni senza Serie A", "Recupero", "23:59",
  "Prossime aste automatiche previste", 'id="auction-predicted-list"',
  'id="auction-predicted-empty"', "giorno, data e ora precisi"]) {
  check("aste contains " + text, aste.includes(text));
}
check("aste has no finished/direct catalog", !aste.includes("Aste finite e acquisti") &&
  !aste.includes('id="auction-finished-list"') &&
  !aste.includes('id="direct-purchase-list"') &&
  !aste.includes("Acquisti diretti in attesa"));
const acquisti = read("acquisti.html");
for (const text of ["<h2>Acquisti</h2>", 'data-page="purchases"',
  'id="purchase-counter"', 'id="purchase-team-selector"',
  'id="direct-opportunities"', 'id="reserved-purchases"',
  'id="completed-purchases"', 'id="purchase-summary"',
  'id="completed-team-filter"', 'id="completed-type-filter"',
  "Opportunità acquisto diretto", "In attesa / riservati",
  "Acquisti completati", "Riepilogo tutte le società",
  "massimo <strong id=\"purchase-limit-label\">6 acquisti</strong>",
  "non potrà più manifestare interessi, partecipare ad aste o acquistare"]) {
  check("acquisti contains " + text, acquisti.includes(text));
}
check("acquisti nav after aste before trades", home.indexOf('aria-label="Aste"') <
  home.indexOf('aria-label="Acquisti"') && home.indexOf('aria-label="Acquisti"') <
  home.indexOf('aria-label="Valutatore scambi ↗"'));
check("home purchases card next to auctions", home.includes('href="acquisti.html?v=53">') && home.includes("<strong>Acquisti</strong>") &&
  home.indexOf("<strong>Aste</strong>") < home.indexOf("<strong>Acquisti</strong>") && home.indexOf("<strong>Acquisti</strong>") <
  home.indexOf("Immagine interessi"));
for (const text of ["function purchaseCountsFor", "function renderPurchases()",
  "function renderPurchaseLimitBanner()", "market_purchase_limit_summary",
  "market_set_purchase_limit", "ATTENZIONE: ultimo acquisto disponibile",
  "ATTENZIONE: stai occupando l’ultimo posto acquisti",
  "lastSlotWarnedAuctionIds", "largeWarning: true",
  "Limite acquisti completato", "Non puoi più manifestare interessi",
  "partecipare ad aste o acquistare", "purchase-slot is-reserved",
  "Revoca acquisto diretto"]) {
  check("script purchases " + text, script.includes(text));
}
check("direct revoke only rendered in purchases flow",
  script.includes("function directPurchaseCardHtml") &&
  script.includes("completedPurchaseItems()") &&
  !aste.includes("revoke-direct-purchase"));
const purchaseSql = read("supabase/acquisti-limite-5.sql");
for (const text of ["max_purchases_per_team integer not null default 5",
  "market_purchase_counts", "market_purchase_limit_summary",
  "market_set_purchase_limit", "market_purchase_limit_cleanup",
  "market_assert_purchase_slot_available",
  "market_can_manifest_interest", "interests_insert_own_open",
  "Non puoi più manifestare interessi, partecipare ad aste o acquistare",
  "auction_admin_validate", "auction_admin_reject", "auction_admin_cancel",
  "direct_purchase_internal", "auction_join", "auction_bid",
  "purchase_limit_changed", "revoke all on function public.market_purchase_limit_summary() from public, anon"]) {
  check("purchase sql " + text, purchaseSql.includes(text));
}
check("purchase sql does not update credits or rosters",
  !/update public\.(team_credits|roster_players)/i.test(purchaseSql));
check("admin purchase limit control", admin.includes('id="purchase-limit-form"') &&
  admin.includes('id="admin-purchase-limit"') &&
  admin.includes('href="acquisti.html?v=53"'));
check("readme purchase limit rules", readme.includes("acquisti-limite-5.sql") &&
  readme.includes("massimo **6 acquisti**") &&
  readme.includes("avviso grande e chiaro") &&
  readme.includes("Acquisti completati"));
check("auction nav after ranking", home.indexOf('aria-label="Classifica interessi"') <
  home.indexOf('aria-label="Aste"') && home.indexOf('aria-label="Aste"') <
  home.indexOf('aria-label="Valutatore scambi ↗"'));
check("home auction card", home.includes('href="aste.html?v=53">') && home.includes("<strong>Aste</strong>"));
for (const text of ["function renderAuctions()", "auction_schedule", "auction_join", "auction_heartbeat",
  "auction_bid", "auction_leave", "auction_admin_validate", "Lascia giocatore",
  "Offerta personalizzata (totale)", "Rimandata / in attesa",
  "Manifestare interesse e partecipare", "Asta iniziata: non è più possibile aggiungersi"]) {
  check("script auction " + text, script.includes(text));
}
const auctionSql = read("supabase/aste.sql");
for (const text of ["create table if not exists public.auctions",
  "create table if not exists public.auction_participants",
  "create table if not exists public.auction_presence",
  "create table if not exists public.auction_bids",
  "create table if not exists public.auction_events",
  "auction_schedule", "auction_join", "auction_start", "auction_bid", "auction_leave",
  "interests_auction_participants_sync", "auction_reconcile_participants",
  "auction_admin_validate", "interval '25 seconds'",
  "servono almeno due società interessate",
  "revoke all on public.auctions", "supabase_realtime"]) {
  check("auction sql " + text, auctionSql.includes(text));
}
check("base auction sql does not update credits or rosters",
  !/update public\.(team_credits|roster_players)/i.test(auctionSql));
const marketSql = read("supabase/mercato-aste-2027.sql");
for (const text of ["purchases_open_at", "2027-01-01 00:00:00 Europe/Rome",
  "player_market_state", "direct_purchases", "direct_purchase_player",
  "direct_purchase_admin_revoke", "market_run_auction_automation",
  "fanta-market-auction-automation", "'*/5 * * * *'",
  "market_set_auto_auctions_enabled", "interval '2 days'",
  "scheduling_mode", "is_recovery", "auto_managed",
  "cancelled_below_two_interests", "recovery_scheduled",
  "revoke all on public.player_market_state, public.direct_purchases",
  "status = 'active'", "supabase_realtime"]) {
  check("market sql " + text, marketSql.includes(text));
}
check("market sql does not update credits or rosters",
  !/update public\.(team_credits|roster_players)/i.test(marketSql));
for (const text of ["function directPurchaseInfo", "function marketStatusHtml",
  "Acquista ora — 1 credito", "direct_purchase_player",
  "direct_purchase_admin_revoke", "market_set_auto_auctions_enabled",
  "player_market_state", "direct_purchases", "availablePlayers()",
  "Acquisto diretto", "Recupero programmato", "Programmata automaticamente"]) {
  check("script market " + text, script.includes(text));
}
const v36Sql = read("supabase/v36-acquisto-diretto-terzo-giorno.sql");
check("v36 direct purchase third day sql", v36Sql.includes("interval '2 days'") &&
  v36Sql.includes("03/01/2027") && v36Sql.includes("market_direct_eligible_at") &&
  !v36Sql.includes("interval '10 days'"));
const v37Sql = read("supabase/v37-aste-dal-12-gennaio.sql");
check("v37 historical sql kept", v37Sql.includes("market_auctions_open_at") &&
  v37Sql.includes("2027-01-12 00:00:00 Europe/Rome"));
const v38Sql = read("supabase/v38-aste-giorni-senza-serie-a.sql");
check("v38 auctions on days without serie a sql",
  v38Sql.includes("market_auction_day_allowed") &&
  v38Sql.includes("date '2027-01-01'") && v38Sql.includes("date '2027-01-04'") &&
  v38Sql.includes("date '2027-01-08'") && v38Sql.includes("date '2027-01-12'") &&
  v38Sql.includes("date '2027-01-28'") && v38Sql.includes("date '2027-02-02'") &&
  v38Sql.includes("date '2027-02-03'") &&
  v38Sql.includes("'2027-01-01 00:00:00 Europe/Rome'") &&
  v38Sql.includes("market_direct_eligible_at") &&
  v38Sql.includes("market_preview_find_auction_slot") &&
  v38Sql.includes("auction_validate_schedule_slot") &&
  v38Sql.includes("auction_propose_date") &&
  script.includes('min="2027-01-01" data-proposal-date') &&
  script.includes("function auctionDayAllowed") &&
  aste.includes('min="2027-01-01T21:00"') &&
  aste.includes("giorni senza Serie A"));
check("readme january market rules", readme.includes("01/01/2027") &&
  readme.includes("giorni senza Serie A") &&
  readme.includes("massimo **12 per sera**") &&
  readme.includes("mercato-aste-2027.sql"));
for (const page of pages) {
  const html = read(page);
  check(page + " no stale cache version", !html.includes("?v=" + "25") && !html.includes("?v=" + "26") && !html.includes("?v=" + "27") && !html.includes("?v=" + "28") && !html.includes("?v=" + "29") && !html.includes("?v=" + "30") && !html.includes("?v=" + "31") && !html.includes("?v=" + "32") && !html.includes("?v=" + "33") && !html.includes("?v=" + "34") && !html.includes("?v=" + "35") && !html.includes("?v=" + "36") && !html.includes("?v=" + "37"));
  check(page + " internal links v38",
    !/href="(?:index|dashboard|svincolati|classifica|aste|acquisti|scambi|comparatore|analisi-squadra|probabili|formazione|admin)\.html(?:#|")/.test(html));
}
check("script/readme no stale cache version", !script.includes("?v=" + "25") && !script.includes("?v=" + "26") && !script.includes("?v=" + "27") && !script.includes("?v=" + "28") && !readme.includes("?v=" + "25") && !readme.includes("?v=" + "26") && !readme.includes("?v=" + "27") && !readme.includes("?v=" + "28") && !readme.includes("?v=" + "29") && !script.includes("?v=" + "30") && !readme.includes("?v=" + "30") && !script.includes("?v=" + "31") && !readme.includes("?v=" + "31") && !script.includes("?v=" + "32") && !readme.includes("?v=" + "32") && !script.includes("?v=" + "33") && !readme.includes("?v=" + "33") && !script.includes("?v=" + "34") && !readme.includes("?v=" + "34") && !script.includes("?v=" + "35") && !readme.includes("?v=" + "35") && !script.includes("?v=" + "36") && !readme.includes("?v=" + "36") && !script.includes("?v=" + "37") && !readme.includes("?v=" + "37"));
check("all page redirects v38", ["svincolati.html?v=53", "classifica.html?v=53", "aste.html?v=53",
  "acquisti.html?v=53", "comparatore.html?v=53", "analisi-squadra.html?v=53", "admin.html?v=53",
  "index.html?v=53"].every((url) => script.includes(url)));
check("home next auction precise date slot", home.includes('id="home-next-auction"') &&
  script.includes("stat-next-auction") && script.includes("formatAuctionDateTime(nextAt)"));
for (const text of ["function formatAuctionDateTime", "market_auto_auction_preview",
  "function autoAuctionPreviewForPlayer", "function renderPredictedAuctions()",
  "Asta automatica prevista:", "Data prevista in base agli interessi attuali",
  "può cambiare se cambiano gli interessi, se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla",
  "programmazione automatica disattivata: il SUPER ADMIN programmerà l’asta manualmente",
  "insufficient_eligible_teams", "suppressed_by_super_admin",
  "timeZone: \"Europe/Rome\""]) {
  check("script auction preview " + text, script.includes(text));
}
check("script no generic automatic auction date", !script.includes("verrà programmata dal 01/01/2027") &&
  !script.includes("verrà programmata martedì o giovedì"));
const previewSql = read("supabase/aste-automatiche-previsioni.sql");
for (const text of ["market_auto_auction_preview_internal",
  "market_auto_auction_preview()", "market_preview_find_auction_slot",
  "market_eligible_interest_count", "interest_count desc",
  "multi_since asc nulls last", "interval '2 hours'",
  "automation_disabled", "suppressed_by_super_admin",
  "insufficient_eligible_teams", "revoke all on function public.market_auto_auction_preview()",
  "grant execute on function public.market_auto_auction_preview()"]) {
  check("preview sql " + text, previewSql.includes(text));
}
check("preview sql read only no auction insert", !/insert into public\.auctions/i.test(previewSql));
check("readme auction preview rules", readme.includes("aste-automatiche-previsioni.sql") &&
  readme.includes("Prossime aste automatiche") &&
  readme.includes("giorni senza Serie A"));
for (const text of ["Altre società possono aggiungersi fino all’avvio effettivo",
  "poi l’elenco si blocca",
  "altre società interessate potranno aggiungersi fino all’avvio effettivo",
  "Regola partecipanti"]) {
  check("aste explicit join rule " + text, aste.includes(text));
}
check("no frozen-at-scheduling text", ![aste, script, readme].some((text) =>
  new RegExp("con" + "gelat|alla programmazione[^<.]{0,80}(?:blocc|fiss)", "i").test(text)));
check("cancelled auctions have no visible section", !aste.includes("auction-cancelled") &&
  !aste.includes("Aste annullate") && !script.includes("auction-cancelled"));
check("cancelled auctions filtered in query and state",
  script.includes('.neq("status", "cancelled")') &&
  script.includes('state.auctions = (auctions.data || []).filter((a) => a.status !== "cancelled")') &&
  script.includes("onlyVisibleAuction"));
check("cancelled auction room closes with temporary toast",
  script.includes("L’asta è stata annullata dal SUPER ADMIN.") &&
  script.includes("previouslySelectedWasVisible") &&
  script.includes("data.auction.status === 'cancelled'"));
check("no persistent cancelled badge label", !script.includes('return "Annullata"') &&
  !script.includes('return "Non validata"'));
check("cancelled auctions hidden by RLS with children",
  auctionSql.includes("auction_is_visible") &&
  auctionSql.includes("using (public.is_active_user() and status <> 'cancelled')") &&
  (auctionSql.match(/public\.auction_is_visible\(auction_id\)/g) || []).length >= 4);
check("readme cancelled auctions invisible", readme.includes("sparisce subito dalla sezione") &&
  readme.includes("storico visibile delle annullate"));
check("login profile maybeSingle", script.includes('.eq("id", state.user.id).maybeSingle()'));
check("login clear Italian error", script.includes("Nome società o password non corretti") &&
  script.includes("cannot coerce the result to a single json object"));
check("login stale error cleared on input", script.includes('on("#login-username", "input", clearLoginError)') &&
  script.includes('on("#login-password", "input", clearLoginError)'));
check("invalid portal session signed out", script.includes("invalidSession") &&
  script.includes("await sb.auth.signOut()"));

for (const text of ["function renderComparator()", "function comparatorEntries()",
  "function comparatorVerdict(a, b)", "free_agent_stats", "import_assisted_stats",
  "Stato titolarità: categoria privata della società proprietaria",
  "Ruoli diversi", "Confronto copiato"]) {
  check("script comparator " + text, script.includes(text));
}
check("old probabili/formazione UI absent", !analisi.includes("Titolare probabile") &&
  !analisi.includes("Dati insufficienti") && !home.includes(">Probabili</a>") &&
  !home.includes(">Formazione consigliata</a>") &&
  (home.match(/Analisi avanzata squadra/g) || []).length >= 1 &&
  !home.includes("Indice 0"));
for (const text of ["function lineupAssessment", "difficoltà partita:",
  "Titolare probabile", "Dati insufficienti", "privateCategory", "categoryLabel"]) {
  check("script/model lineup categories " + text,
    script.includes(text) || read("trade-model.js").includes(text));
}
check("script no old numeric index", !script.includes("privateIndex") &&
  !script.includes("lineup-player-index") && !script.includes("Indice Probabili") &&
  !script.includes("x.semaphore"));
check("comparator verdict preserved", script.includes('addComponent("fantamedia", 40') &&
  script.includes('addComponent("continuità (partite a voto)", 25') &&
  script.includes('addComponent("bonus/malus per partita a voto", 20') &&
  script.includes('addComponent("disponibilità nota", 10') &&
  script.includes('addComponent("valore stimato resto stagione", 5'));
check("old probabili editor absent", !analisi.includes('id="lineup-reason"') &&
  !script.includes("async function handleLineupSave"));
const probabiliSql = read("supabase/probabili.sql");
const probabiliCategoriesSql = read("supabase/probabili-categorie.sql");
check("probabili privacy rls preserved", probabiliSql.includes("lineup_select_own") &&
  probabiliSql.includes("rp.profile_id = auth.uid()") &&
  probabiliSql.includes("lineup_write_super") &&
  probabiliSql.includes("revoke all on public.lineup_status from anon"));
check("probabili categories migration", probabiliCategoriesSql.includes("add column if not exists reason") &&
  probabiliCategoriesSql.includes("add column if not exists expires_at") &&
  probabiliCategoriesSql.includes("interval '7 days'"));
check("readme analisi replaces old sections", readme.includes("Analisi avanzata squadra") &&
  readme.includes("vecchi URL") && readme.includes("reindirizzano alla nuova pagina"));
const comparatorSql = read("supabase/comparatore.sql");
for (const text of ["create table if not exists public.free_agent_stats",
  "free_agent_stats_select_active", "using (public.is_active_user())",
  "free_agent_stats_insert_super", "revoke all on public.free_agent_stats from anon",
  "create or replace function public.import_assisted_stats",
  "Solo il Super Admin puo importare", "supabase_realtime"]) {
  check("comparator sql " + text, comparatorSql.includes(text));
}
check("readme comparator coverage", readme.includes("343/343 svincolati") &&
  readme.includes("comparatore.html"));

const v30Sql = read("supabase/v30-probabili-recency-proposta-data-aste.sql");
for (const text of ["last_appearance_at", "recent_starts", "recent_bench",
  "hierarchy_rank", "source_kind", "source_checked_at",
  "Secondo portiere: Daffara titolare nelle ultime partite; ultima presenza 24 ottobre.",
  "Sky Sport non ancora pubblicato; fallback LEGAF",
  "auction_propose_date", "schedule_proposed_by_team_name",
  "market_auction_day_allowed(p_date)",
  "time '21:00'", "time '22:50'", "interval '2 hours'",
  "Slot già occupato", "massimo 12 aste",
  "Solo una società interessata/partecipante o il SUPER ADMIN",
  "date_proposed_created", "auction_date_proposed",
  "grant execute on function public.auction_propose_date(uuid, date, time)"]) {
  check("v30 sql " + text, v30Sql.includes(text));
}
check("v30 sql does not update credits or rosters",
  !/update public\.(team_credits|roster_players)/i.test(v30Sql));
for (const text of ["function auctionProposalHtml", "function canProposeAuctionDate",
  "function auctionProposerText", "auction_propose_date",
  "Proponi data asta", "Primo slot libero dalle 21:00",
  "Solo nei giorni senza Serie A", "Sposta asta",
  "Data proposta/spostata da", "preservedProposals",
  "rankScore"]) {
  check("script v30 " + text, script.includes(text) || read("trade-model.js").includes(text));
}
check("analisi no old sky probabili content", !analisi.includes("Sky Sport è la fonte primaria") &&
  !analisi.includes("recency prevale sui totali stagionali"));
check("aste v30 proposal rules",
  aste.includes("proporre una data") &&
  aste.includes("giorno senza Serie A") &&
  aste.includes("21:00–22:50") &&
  aste.includes("Tutti vedranno nuova data precisa e chi l’ha proposta"));
check("readme v30 rules", readme.includes("v30-probabili-recency-proposta-data-aste.sql") &&
  readme.includes("auction_propose_date") &&
  readme.includes("auction_propose_date"));
const edgeSync = read("supabase/functions/trade-factors-sync/index.ts");
check("edge sync preserves recency and writes baseline",
  edgeSync.includes("recency/gerarchie Probabili") &&
  edgeSync.includes("baseline_mp: f.mp") &&
  !edgeSync.includes("recent_starts:") &&
  !edgeSync.includes("lineup_status"));
for (const text of ["function buildAuctionsImageData", "function createAuctionsImageCanvas",
  "function downloadAuctionsImage", "ASTE PROGRAMMATE E PREVISTE",
  "Prevista automatica", "Programmata · data proposta da una società",
  "In attesa delle società coinvolte", "fanta-castronuovo-aste",
  "btn-download-auctions-image", "Gli acquisti completati sono nella sezione Acquisti",
  "visibleStatuses", "awaiting_validation"]) {
  check("script auctions image " + text, script.includes(text));
}
check("aste download auctions image button",
  aste.includes("↓ Scarica immagine aste") &&
  aste.includes("btn-download-auctions-image"));
check("readme auctions images",
  readme.includes("ASTE PROGRAMMATE E PREVISTE") &&
  readme.includes("Scarica immagine aste") &&
  readme.includes("fanta-castronuovo-aste-YYYY-MM-DD.png"));

for (const [pageName, html, prefix] of [["analisi", analisi, "analysis"]]) {
  check(pageName + " fantametric file guide", html.includes('class="card fantametric-card"') &&
    html.includes('id="' + prefix + '-fantametric-team"') &&
    html.includes('data-fantametric-download="' + prefix + '"') &&
    html.includes('data-fantametric-league-download="' + prefix + '"') &&
    html.includes("↓ Scarica file della mia rosa") &&
    html.includes("↓ Scarica file completo rose lega") &&
    html.includes('href="https://fantametric.it/dashboard?tab=roster" target="_blank" rel="noopener noreferrer">Apri Fantametric ↗</a>') &&
    html.includes("una volta su ogni telefono/browser") &&
    html.includes("Importa Excel") &&
    html.includes("Guida dettagliata: come importare il file in Fantametric") &&
    html.includes("Se un nome non viene riconosciuto") &&
    html.includes("Perché usare Fantametric") &&
    html.includes("Fantaindex 1–9") &&
    html.includes("xG, xA e xGC") &&
    html.includes("Ordine panchina") &&
    html.includes("Abbinamenti") &&
    html.includes("file della <strong>singola società</strong>") &&
    html.includes("non importarlo in una sola squadra Fantametric") &&
    html.includes("25 giocatori") &&
    html.includes("non in navigazione privata") &&
    html.includes("cancellando i dati del browser") &&
    !html.includes("Copia la mia rosa") &&
    !html.includes("copia-incolla massivo") &&
    !html.includes('id="' + prefix + '-fantametric-fallback"'));
  check(pageName + " fantametric no league data in url",
    !/fantametric\.it\/dashboard\?tab=roster&/.test(html));
}
check("script fantametric privacy and xlsx", script.includes("function fantametricRosterRows(roster, factors)") &&
  script.includes("function fantametricWorkbookBlob(sheets)") &&
  script.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") &&
  script.includes("factor.matched_name") &&
  script.includes("if (!isSuperAdmin()) return state.profile.id") &&
  script.includes('const select = $("#" + prefix + "-team-select")') &&
  script.includes("roster.length !== 25") &&
  script.includes("teams.length !== 8") &&
  script.includes('renderFantametricCard("analysis", teamId)') &&
  script.includes("downloadFantametricRoster(button.dataset.fantametricDownload)") &&
  script.includes("downloadFantametricLeague(button.dataset.fantametricLeagueDownload)") &&
  !script.includes("copyFantametricRoster") &&
  !script.includes("data-fantametric-copy"));
check("readme fantametric file import", readme.includes("Analisi avanzata squadra") &&
  readme.includes("Scarica file della mia rosa") &&
  readme.includes("rose-lega-fanta-castronuovo.xlsx") &&
  readme.includes("https://fantametric.it/dashboard?tab=roster") &&
  readme.includes("Nessun dato viene inviato automaticamente") &&
  readme.includes("una volta per telefono/browser"));
// v40 app professionale: home organizzata, niente blocco sistema/date dati
check("v40 no big system block", !home.includes("home-system-status") && !home.includes("home-data-updated") && !home.includes("Sistema operativo"));
check("v40 home greeting and counters", home.includes('id="home-greeting"') && home.includes('id="stat-my-purchases"') && home.includes('id="stat-next-auction"'));
check("v40 script no data update dates main", !script.includes("fattori aggiornati il") && !script.includes("Dati fattori aggiornati il") && !script.includes("Fonti e date"));
check("v40 css app", read("style.css").includes("v40 app professionale") && read("style.css").includes(".home-hero"));
check("v53 futuristic glass restyling", read("style.css").includes("v53 restyling futuristico approvato") && read("style.css").includes("backdrop-filter:blur(14px)") && read("style.css").includes(".bottom-nav-item.is-active"));
// v42 PWA e notifiche push
{
  const manifest = JSON.parse(read("manifest.webmanifest"));
  check("v42 manifest identity", manifest.name === "Portale Interattivo FANTA CASTRONUOVO" &&
    manifest.short_name === "Portale Interattivo FANTA CASTRONUOVO" && manifest.start_url === "dashboard.html" &&
    manifest.display === "standalone" && manifest.theme_color === "#04193a" &&
    manifest.background_color === "#04193a" && manifest.lang === "it");
  check("v42 manifest official logo icon", manifest.icons.length === 1 &&
    manifest.icons[0].src === "../FANTA-CASTRONUOVO/assets/img/logo.png" &&
    manifest.icons[0].sizes === "1179x1152" &&
    manifest.icons[0].type === "image/png" &&
    manifest.icons[0].purpose === "any");
  check("v42 no short FANTA app name", !read("dashboard.html").includes('content="FANTA"'));
  check("v42 local generated png icons", ["assets/apple-touch-icon.png","assets/icon-192.png","assets/icon-512.png","assets/icon-maskable-512.png"].every((icon)=>fs.statSync(path.join(root,icon)).size>1000));
  const sw = read("sw.js");
  check("v42 sw official logo icon", sw.includes('"../FANTA-CASTRONUOVO/assets/img/logo.png"') && !sw.includes("portale-interattivo-icon.jpg"));
  check("v42 sw versioned shell", sw.includes('const CACHE_NAME = "fanta-portale-v53"') &&
    sw.includes('"notifiche.html"') && sw.includes('"manifest.webmanifest"') &&
    sw.includes('"style.css?v=53"') && sw.includes('"script.js?v=53"'));
  check("v42 sw network-first pages", sw.includes('request.mode === "navigate"') &&
    sw.includes("networkFirst(request, \"dashboard.html\")"));
  check("v42 sw never caches api/private", sw.includes("url.origin !== self.location.origin") &&
    sw.includes("rest|auth|realtime|functions|storage") && !sw.includes("supabase.co") &&
    sw.includes('request.method !== "GET"'));
  check("v42 sw push and click", sw.includes('addEventListener("push"') &&
    sw.includes("showNotification") && sw.includes('addEventListener("notificationclick"') &&
    sw.includes("openWindow") && sw.includes("client.focus()") &&
    sw.includes("payload.data && payload.data.url"));
  check("v42 sw controlled activation", sw.includes("self.skipWaiting()") &&
    sw.includes("self.clients.claim()") && sw.includes("caches.delete(key)"));
  const notifiche = read("notifiche.html");
  check("v42 notifiche page", notifiche.includes('data-page="notifications"') &&
    notifiche.includes('id="notif-enable-button"') && notifiche.includes("Attiva notifiche") &&
    notifiche.includes("Disattiva su questo dispositivo") &&
    notifiche.includes('id="notif-test-button"') && notifiche.includes("Invia notifica di prova") &&
    notifiche.includes('id="notif-permission-status"') &&
    notifiche.includes("Notifiche in attivazione"));
  for (const category of ["interessi", "aste", "promemoria", "live", "acquisti", "annunci"]) {
    check("v42 notifiche pref " + category,
      notifiche.includes('data-notif-pref="' + category + '"') &&
      script.includes('"' + category + '"'));
  }
  check("v42 promemoria solo 10 minuti", notifiche.includes("avviso 10 minuti prima dell’asta") &&
    script.includes("10 minuti prima dell’asta") &&
    !notifiche.includes("15 minuti") && !notifiche.includes("1 ora prima") &&
    !script.includes("15 minuti prima") && !script.includes("1 ora prima"));
  check("v42 install guides", notifiche.includes("Aggiungi alla schermata Home") &&
    notifiche.includes("iOS 16.4") && notifiche.includes("Condividi") &&
    notifiche.includes("Installa app") && notifiche.includes('id="notif-install-button"'));
  check("v42 home notifiche card", home.includes('href="notifiche.html?v=53">') &&
    home.includes("<strong>Notifiche</strong>"));
  check("v42 script pwa wiring", script.includes('navigator.serviceWorker.register("sw.js"') &&
    script.includes('sb.rpc("push_subscribe"') && script.includes('sb.rpc("push_unsubscribe"') &&
    script.includes('sb.functions.invoke("push-sender", { body: { action: "test" } })') &&
    script.includes('"beforeinstallprompt"') && script.includes("window.FANTA_CONFIG") &&
    script.includes("vapidPublicKey") && script.includes('"notification_preferences"') &&
    script.includes('notifications: "notifiche.html?v=53"') &&
    script.includes("initNotificationsPage()") && script.includes("userVisibleOnly: true"));
  check("v43 push rpc parameter names", script.includes('sb.rpc("push_subscribe", {\n    p_endpoint: subscription.endpoint,\n    p_p256dh: keys.p256dh,\n    p_auth: keys.auth,\n    p_user_agent: navigator.userAgent\n  })') &&
    script.includes('sb.rpc("push_unsubscribe", { p_endpoint: subscription.endpoint })') &&
    script.includes('sb.rpc("notification_preferences_update", { p_prefs: patch })'));
  check("v43 no legacy push rpc parameter names", !/sb\.rpc\("push_subscribe", \{\s*(endpoint|p256dh|auth|user_agent):/.test(script) &&
    !script.includes('sb.rpc("push_unsubscribe", { endpoint:'));
  check("v44 notification prompt first home access", script.includes("maybeShowNotificationPrompt();") &&
    script.includes('PAGE !== "dashboard"') && script.includes("Attiva le notifiche") &&
    script.includes("10 minuti prima dell’asta") && script.includes("ti supera con un rilancio") &&
    script.includes("acquisto diretto disponibile"));
  check("v44 notification prompt later only session", script.includes("sessionStorage.setItem(notificationPromptDismissedKey()") &&
    script.includes('id="notif-prompt-later-button">Più tardi</button>') &&
    !script.includes("localStorage.setItem(notificationPromptDismissedKey()"));
  check("v44 notification prompt denied and ios install", script.includes("Impostazioni → Notifiche") &&
    script.includes("iosNeedsInstall") && script.includes('mainButton.textContent = "Installa app"'));
  check("v44 permission only from prompt tap", script.includes("mainButton.onclick = async () => {") &&
    script.includes("const result = await enablePushNotifications();"));
  check("v49 prompt closes when permission granted", script.includes('if (permission === "granted") {') &&
    script.includes("closeNotificationPrompt(false);") &&
    script.includes("withTimeout(savePushSubscription(subscription), 12000"));
  check("v49 prompt inline error feedback", script.includes('id="notif-prompt-status"') &&
    script.includes("notif-prompt-status is-error") &&
    script.includes("Attivazione in corso…"));
  check("v50 new free agent push sql", read("supabase/v50-notifica-nuovo-listone.sql").includes("players_push_new_free_agent") &&
    read("supabase/v50-notifica-nuovo-listone.sql").includes("'annunci_mercato'") &&
    read("supabase/v50-notifica-nuovo-listone.sql").includes("'nuovo-listone:' || new.id::text"));
  check("v50 notifiche annunci nuovi listone", notifiche.includes("nuovi giocatori aggiunti al listone"));
  check("v52 svincolo obbligatorio ui", script.includes("chooseReleaseDialog") &&
    script.includes("È andato all’estero?") && script.includes("auction_choose_release") &&
    script.includes("Validazione bloccata") && script.includes("Math.ceil(Number(cost || 0) / 2)"));
  check("v52 svincolo sql", read("supabase/v52-svincolo-obbligatorio-crediti.sql").includes("market_apply_roster_swap") &&
    read("supabase/v52-svincolo-obbligatorio-crediti.sql").includes("ceil(coalesce(p_cost,0)/2)") &&
    read("supabase/v52-svincolo-obbligatorio-crediti.sql").includes("'departed'") &&
    read("supabase/v52-svincolo-obbligatorio-crediti.sql").includes("market_reverse_roster_swap"));
  check("v42 config vapid public key", read("config.js").includes(
    'vapidPublicKey: "BK2P5gUtFbjpkBHdY87BrirNxcM2VZgGAXvbv9yKk4218J9fCq17DSR7q2o7CwZ_tjcjBQVZAiMxvLzdTBgHmiM"'));
  for (const page of ["dashboard.html", "svincolati.html", "classifica.html",
    "aste.html", "acquisti.html", "comparatore.html", "analisi-squadra.html",
    "notifiche.html", "admin.html"]) {
    const html = read(page);
    const titleAt = html.indexOf('<p class="header-title">FANTA CASTRONUOVO</p>');
    const installAt = html.indexOf('data-install-app');
    const actionsAt = html.indexOf('<div class="header-actions">');
    check(page + " header install button beside portal title",
      titleAt >= 0 && installAt > titleAt && actionsAt > installAt &&
      html.includes('class="header-install-button"') &&
      html.includes('aria-label="Installa app sulla schermata Home"') &&
      html.includes('data-install-label>Installa app</span>') &&
      html.includes('data-install-label-short aria-hidden="true">Installa</span>'));
  }
  check("login install button", read("index.html").includes(
    'class="header-install-button login-install-button"') &&
    read("index.html").includes("data-install-app"));
  check("v42 header install behavior", script.includes("function renderInstallAppButtons()") &&
    script.includes('$$("[data-install-app]")') &&
    script.includes('button.addEventListener("click", promptInstallApp)') &&
    script.includes('installed ? "App installata" : "Installa app"') &&
    script.includes('installed ? "Installata" : "Installa"') &&
    script.includes("await promptEvent.prompt()") &&
    script.includes("await promptEvent.userChoice") &&
    script.includes("function openInstallHelp()") &&
    script.includes("Aggiungi alla schermata Home") &&
    script.includes("Tocca <strong>Condividi</strong>") &&
    script.includes('window.addEventListener("appinstalled"'));
  check("v42 header install css", read("style.css").includes(".header-install-button") &&
    read("style.css").includes(".header-install-label-short") &&
    read("style.css").includes(".install-help-backdrop") &&
    read("style.css").includes("@media(max-width:760px)"));
  check("v42 css notifiche", read("style.css").includes("v42 PWA e notifiche") &&
    read("style.css").includes(".notif-switch"));
}
// v39 restyling: semplice, mobile-first, dettagli chiusi
const css = read("style.css");
for (const text of ["v39 restyling", ".bottom-nav", ".rules-details", ".next-steps", ".nav-icon"]) {
  check("css v39 " + text, css.includes(text));
}
for (const page of ["dashboard.html","svincolati.html","classifica.html","aste.html","acquisti.html","comparatore.html","analisi-squadra.html","notifiche.html"]) {
  const html = read(page);
  check(page + " bottom nav", html.includes('class="bottom-nav"') && html.includes("Navigazione rapida"));
  check(page + " nav icons", html.includes('class="nav-icon"'));
}
for (const page of ["svincolati.html","classifica.html","aste.html","acquisti.html"]) {
  check(page + " rules in closed details", read(page).includes('<details class="rules-details"><summary>Come funziona</summary>'));
}
check("home next appointment 1 january", home.includes("Venerdì 1 gennaio 2027") &&
  home.includes("Acquisti diretti aperti") && home.includes("Aste automatiche da venerdì 8 gennaio alle 21:00"));
check("analisi guides closed by default", !analisi.includes('<details class="fantametric-guide" open>'));
check("no v40 cache residue", !pages.some((page) => read(page).includes("?v=40")) && !script.includes("?v=40") && !read("style.css").includes("?v=40"));

// v45 limite 6 e aste automatiche dall'8 gennaio
{
  const v45Sql = read("supabase/v45-limite-6-aste-automatiche-8-gennaio.sql");
  check("v45 sql limit 6", v45Sql.includes("set max_purchases_per_team = 6") &&
    v45Sql.includes("alter column max_purchases_per_team set default 6"));
  check("v45 sql auto open jan 8", v45Sql.includes("market_auto_auctions_open_at") &&
    v45Sql.includes("'2027-01-08 00:00:00 Europe/Rome'") &&
    v45Sql.includes("market_schedule_auto_auction_internal") &&
    v45Sql.includes("market_auto_auction_preview_internal"));
  check("v45 frontend limit 6 auto jan 8", script.includes("? 6 : raw") &&
    script.includes("Aste automatiche 8 gennaio, 21:00") &&
    aste.includes("da venerdì 08/01/2027 alle 21:00") &&
    acquisti.includes("6/6 completati") &&
    !aste.includes("5/5") && !acquisti.includes("5/5"));
  check("v45 manual proposal jan 1 kept", script.includes('min="2027-01-01" data-proposal-date') &&
    aste.includes('min="2027-01-01T21:00"'));
  const v46Sql = read("supabase/v46-preview-aste-automatiche-8-gennaio.sql");
  check("v46 preview floor jan 8 guarded", v46Sql.includes("v46: floor preview non patchato") &&
    v46Sql.includes("v46: slot preview non patchato") &&
    script.includes('AUTO_AUCTIONS_FIRST_AT = new Date("2027-01-08T21:00:00+01:00")') &&
    script.includes("Difesa v46: nessuna previsione automatica prima"));
}
{
  const start = script.indexOf("function fantametricRosterRows(roster, factors)");
  const end = script.indexOf("function fantametricTeamId(prefix)", start);
  const api = new Function(script.slice(start, end) +
    "\nreturn { rows: fantametricRosterRows, workbook: fantametricWorkbookBlob };")();
  const roles = [["P", 3], ["D", 8], ["C", 8], ["A", 6]];
  const roster = [];
  const factors = [];
  for (const [role, count] of roles) {
    for (let i = 1; i <= count; i++) {
      const rosterName = role + " Abbreviato " + i;
      roster.push({ name: rosterName, role });
      factors.push({ player_key: rosterName.toLowerCase(), matched_name: "Nome Completo " + role + i });
    }
  }
  const rows = api.rows(roster.slice().reverse(), factors);
  check("fantametric rows 25 full names ordered roles", rows.length === 25 &&
    rows[0][0] === "Nome Completo P1" && rows[0][1] === "P" &&
    rows[2][0] === "Nome Completo P3" && rows[3][0] === "Nome Completo D1" &&
    rows[10][0] === "Nome Completo D8" && rows[11][0] === "Nome Completo C1" &&
    rows[18][0] === "Nome Completo C8" && rows[19][0] === "Nome Completo A1" &&
    rows[24][0] === "Nome Completo A6" && rows[24][1] === "A" &&
    !JSON.stringify(rows).includes("Abbreviato"));
  const sheets = Array.from({ length: 8 }, (_, index) => ({
    name: "Squadra " + (index + 1),
    rows: [["Nome", "Ruolo"], ...rows]
  }));
  return api.workbook(sheets).arrayBuffer().then((buffer) => {
    const bytes = Buffer.from(buffer);
    const text = bytes.toString("utf8");
    check("fantametric xlsx zip workbook 8 sheets", bytes[0] === 0x50 && bytes[1] === 0x4b &&
      text.includes("[Content_Types].xml") && text.includes("xl/workbook.xml") &&
      text.includes("xl/worksheets/sheet8.xml") && text.includes("Squadra 8") &&
      text.includes("Nome Completo A6"));
    console.log("\n" + passed + " static checks passed");
  });
}


