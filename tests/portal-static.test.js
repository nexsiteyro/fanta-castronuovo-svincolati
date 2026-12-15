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
  "scambi.html", "probabili.html", "formazione.html", "admin.html"];
for (const page of pages) {
  const html = read(page);
  check(page + " title portal name", html.includes("<title>PORTALE INTERATTIVO FANTA CASTRONUOVO |"));
  check(page + " cache busting", html.includes("style.css?v=19") && html.includes("script.js?v=19"));
  check(page + " portal favicon", html.includes('href="assets/portale-interattivo-icon.svg?v=19"'));
  check(page + " no official-site image", !html.includes("raw.githubusercontent.com/nexsiteyro/FANTA-CASTRONUOVO"));
  if (page === "index.html") {
    check(page + " full portal image", html.includes('class="login-logo" src="assets/portale-interattivo.svg?v=19"'));
  } else {
    check(page + " header portal image", html.includes('class="brand-logo" src="assets/portale-interattivo-icon.svg?v=19"'));
    check(page + " footer portal image", html.includes('class="footer-logo" src="assets/portale-interattivo.svg?v=19"'));
  }
  if (page !== "index.html") {
    check(page + " header portal name", html.includes("PORTALE INTERATTIVO") && html.includes("FANTA CASTRONUOVO"));
    check(page + " system badge", html.includes('id="system-status-badge"') && html.includes("Verifica sistema"));
    check(page + " no prominent market badge", !html.includes('id="market-badge"') && !html.includes("Mercato: APERTO"));
    check(page + " home link cache-busted", html.includes('href="dashboard.html?v=19"') &&
      !html.includes('href="dashboard.html"'));
    for (const label of ["Home", "Svincolati", "Classifica interessi", "Valutatore scambi",
      "Probabili", "Formazione consigliata", "Pannello Super Admin"]) {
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
  "Classifica interessi", "Scarica immagine interessi", "Valutatore scambi",
  "Probabili", "Formazione consigliata", 'id="home-admin-section"',
  'id="home-activity-list"', 'id="stat-market-state"', 'id="home-data-updated"']) {
  check("home contains " + text, home.includes(text));
}
check("home admin section hidden by default", /id="home-admin-section"[^>]*hidden/.test(home));
const probabili = read("probabili.html");
check("probabili has no best XI section", !probabili.includes('id="lineup-best"') &&
  !probabili.includes("<h3>Miglior undici consigliato</h3>"));
check("probabili links formazione", probabili.includes('href="formazione.html"'));
const formazione = read("formazione.html");
for (const text of ["Formazione consigliata", "Miglior undici consigliato",
  'id="formation-best"', 'id="formation-alternatives"', 'id="formation-copy-button"',
  'id="formation-team-select"']) {
  check("formazione contains " + text, formazione.includes(text));
}
const script = read("script.js");
check("home url cache-busted", script.includes('const HOME_URL = "dashboard.html?v=19"') &&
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
console.log("\n" + passed + " static checks passed");
