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
  "aste.html", "scambi.html", "comparatore.html", "probabili.html", "formazione.html", "admin.html"];
for (const page of pages) {
  const html = read(page);
  check(page + " title portal name", html.includes("<title>PORTALE INTERATTIVO FANTA CASTRONUOVO |"));
  check(page + " cache busting", html.includes("style.css?v=26") && html.includes("script.js?v=26"));
  check(page + " portal favicon", html.includes('href="assets/portale-interattivo-icon.svg?v=26"'));
  check(page + " no official-site image", !html.includes("raw.githubusercontent.com/nexsiteyro/FANTA-CASTRONUOVO"));
  if (page === "index.html") {
    check(page + " full portal image", html.includes('class="login-logo" src="assets/portale-interattivo.svg?v=26"'));
  } else {
    check(page + " header portal image", html.includes('class="brand-logo" src="assets/portale-interattivo-icon.svg?v=26"'));
    check(page + " footer portal image", html.includes('class="footer-logo" src="assets/portale-interattivo.svg?v=26"'));
  }
  if (page !== "index.html") {
    check(page + " header portal name", html.includes("PORTALE INTERATTIVO") && html.includes("FANTA CASTRONUOVO"));
    check(page + " system badge", html.includes('id="system-status-badge"') && html.includes("Verifica sistema"));
    check(page + " no prominent market badge", !html.includes('id="market-badge"') && !html.includes("Mercato: APERTO"));
    check(page + " home link cache-busted", html.includes('href="dashboard.html?v=26"') &&
      !html.includes('href="dashboard.html"'));
    for (const label of ["Home", "Svincolati", "Classifica interessi", "Aste", "Valutatore scambi",
      "Comparatore", "Probabili", "Formazione consigliata", "Pannello Super Admin"]) {
      check(page + " nav " + label, html.includes(">" + label + "</a>"));
    }
  }
}
for (const asset of ["assets/portale-interattivo.svg", "assets/portale-interattivo-icon.svg"]) {
  const svg = read(asset);
  check(asset + " embeds optimized jpeg", svg.startsWith("<svg ") &&
    svg.includes("data:image/jpeg;base64,") && svg.length > 50000);
}
const home = read("dashboard.html");
for (const text of ["<h2>Home</h2>", "Mercato", "Strumenti squadra", "Svincolati",
  "Classifica interessi", "Aste", "Scarica immagine interessi", "Valutatore scambi",
  "Probabili", "Formazione consigliata", 'id="home-admin-section"',
  'id="home-activity-list"', 'id="stat-market-state"', 'id="home-data-updated"']) {
  check("home contains " + text, home.includes(text));
}
check("home admin section hidden by default", /id="home-admin-section"[^>]*hidden/.test(home));
const probabili = read("probabili.html");
check("probabili has no best XI section", !probabili.includes('id="lineup-best"') &&
  !probabili.includes("<h3>Miglior undici consigliato</h3>"));
check("probabili links formazione", probabili.includes('href="formazione.html?v=26"'));
const comparatore = read("comparatore.html");
for (const text of ["<h2>Comparatore</h2>", 'id="comparator-player-a"', 'id="comparator-player-b"',
  'data-comparator-status="roster"', 'data-comparator-status="free"', 'data-comparator-role="P"',
  'id="comparator-swap-button"', 'id="comparator-reset-button"', 'id="comparator-copy-button"',
  "https://www.fantacalcio.it/comparatore/"]) {
  check("comparatore contains " + text, comparatore.includes(text));
}
check("comparatore no iframe", !/<iframe/i.test(comparatore));
check("comparator nav after trades", home.indexOf(">Valutatore scambi</a>") <
  home.indexOf(">Comparatore</a>") && home.indexOf(">Comparatore</a>") <
  home.indexOf(">Probabili</a>"));
check("home comparator card", home.includes('href="comparatore.html?v=26"><strong>Comparatore</strong>'));
const formazione = read("formazione.html");
for (const text of ["Formazione consigliata", "Miglior undici consigliato",
  'id="formation-best"', 'id="formation-alternatives"', 'id="formation-copy-button"',
  'id="formation-team-select"']) {
  check("formazione contains " + text, formazione.includes(text));
}
const script = read("script.js");
check("home url cache-busted", script.includes('const HOME_URL = "dashboard.html?v=26"') &&
  script.includes("dashboard: HOME_URL"));
check("login/admin redirects cache-busted",
  (script.match(/window\.location\.replace\(HOME_URL\)/g) || []).length === 2 &&
  !script.includes('window.location.replace("dashboard.html")'));
check("home fallback/link normalization cache-busted",
  script.includes("PAGE_FILES[name] || HOME_URL") &&
  script.includes("link.href = HOME_URL"));
check("system ok label", script.includes('ok: "Sistema operativo funzionante"'));
check("system error label", script.includes('error: "Sistema non disponibile"'));
check("activity query only super admin", script.includes("const activityQuery = isSuperAdmin()"));
check("activity realtime only super admin", script.includes('if (isSuperAdmin()) tables.push("activity_logs")'));
check("formation render/copy", script.includes("function renderFormazione()") &&
  script.includes("async function copyFormationSummary()"));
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
for (const text of ["<h2>Aste e acquisti</h2>", "Aste finite e acquisti",
  "Programmazione aste", 'id="auction-room"', 'id="auction-open-list"',
  'id="auction-finished-list"', 'id="direct-purchase-list"',
  'id="auction-auto-toggle"', "01/01/2027", "1 credito dopo 10 giorni",
  "martedì o giovedì alle 21:00", "Recupero", "23:59"]) {
  check("aste contains " + text, aste.includes(text));
}
check("auction nav after ranking", home.indexOf(">Classifica interessi</a>") <
  home.indexOf(">Aste</a>") && home.indexOf(">Aste</a>") <
  home.indexOf(">Valutatore scambi</a>"));
check("home auction card", home.includes('href="aste.html?v=26"><strong>Aste</strong>'));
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
  "market_set_auto_auctions_enabled", "interval '10 days'",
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
check("readme january market rules", readme.includes("11/01/2027") &&
  readme.includes("massimo **12 per sera**") &&
  readme.includes("mercato-aste-2027.sql"));
for (const page of pages) {
  const html = read(page);
  check(page + " no stale cache version", !html.includes("?v=" + "25"));
  check(page + " internal links v26",
    !/href="(?:index|dashboard|svincolati|classifica|aste|scambi|comparatore|probabili|formazione|admin)\.html(?:#|")/.test(html));
}
check("script/readme no stale cache version", !script.includes("?v=" + "25") && !readme.includes("?v=" + "25"));
check("all page redirects v26", ["svincolati.html?v=26", "classifica.html?v=26", "aste.html?v=26",
  "scambi.html?v=26", "probabili.html?v=26", "formazione.html?v=26", "admin.html?v=26",
  "index.html?v=26"].every((url) => script.includes(url)));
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
  readme.includes("non esiste uno storico visibile delle annullate"));
check("login profile maybeSingle", script.includes('.eq("id", state.user.id).maybeSingle()'));
check("login clear Italian error", script.includes("Nome società o password non corretti") &&
  script.includes("cannot coerce the result to a single json object"));
check("login stale error cleared on input", script.includes('on("#login-username", "input", clearLoginError)') &&
  script.includes('on("#login-password", "input", clearLoginError)'));
check("invalid portal session signed out", script.includes("invalidSession") &&
  script.includes("await sb.auth.signOut()"));

for (const text of ["function renderComparator()", "function comparatorEntries()",
  "function comparatorVerdict(a, b)", "free_agent_stats", "import_assisted_stats",
  "Indice Probabili: privato della società proprietaria",
  "Ruoli diversi", "Confronto copiato"]) {
  check("script comparator " + text, script.includes(text));
}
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
console.log("\n" + passed + " static checks passed");
