"use strict";
/* FANTA CASTRONUOVO - Portale Mercato Svincolati
   Frontend vanilla. I permessi reali sono imposti da RLS lato Supabase:
   i controlli qui servono solo a mostrare/nascondere le azioni. */

const sb = window.FantaSupabase ? window.FantaSupabase.client : null;
const state = {
  user: null, profile: null, players: [], interests: [], profiles: [],
  market: { is_open: false }, activity: [],
  roleFilter: "ALL", search: "", sort: "name",
  modalPlayerId: null, realtimeChannel: null, reloadTimer: null,
  confirmResolve: null, promptResolve: null, busy: false
};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const ROLE_NAMES = { P: "Portiere", D: "Difensore", C: "Centrocampista", A: "Attaccante" };
const PAGE = document.body.dataset.page || "login";
const PAGE_FILES = { dashboard: "dashboard.html", players: "svincolati.html", ranking: "classifica.html", admin: "admin.html" };
function on(selector, event, handler) { const el = $(selector); if (el) el.addEventListener(event, handler); }

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
function normalizeKey(value) {
  return String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}
function formatQuotation(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("it-IT", { maximumFractionDigits: 2 }) : "—";
}
function formatDate(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("it-IT", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit"
  });
}
function isSuperAdmin() { return state.profile && state.profile.role === "super_admin"; }
function marketOpen() { return Boolean(state.market && state.market.is_open); }

function toast(message, type = "info") {
  const box = $("#toasts");
  if (!box) return;
  const el = document.createElement("div");
  el.className = "toast" + (type === "success" ? " is-success" : type === "error" ? " is-error" : "");
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), 5200);
}
function setLoading(on, text = "Caricamento…") {
  const lt = $("#loading-text"); const l = $("#loading");
  if (lt) lt.textContent = text;
  if (l) l.hidden = !on;
}
function friendlyError(error, fallback = "Operazione non riuscita. Riprova.") {
  const msg = (error && (error.message || error.error_description || error.details)) || "";
  if (/invalid login credentials/i.test(msg)) return "Credenziali non valide. Controlla nome squadra e password: devono coincidere esattamente, maiuscole incluse.";
  if (/duplicate key|unique/i.test(msg)) return "Elemento gia presente: duplicato non consentito.";
  if (/row-level security|permission denied|not authorized/i.test(msg)) return "Non hai i permessi per questa operazione, oppure il mercato e chiuso.";
  if (/failed to fetch|network/i.test(msg)) return "Connessione non riuscita. Controlla la rete e riprova.";
  return msg || fallback;
}

function confirmDialog(title, message, okLabel = "Conferma") {
  return new Promise((resolve) => {
    state.confirmResolve = resolve;
    $("#confirm-title").textContent = title;
    $("#confirm-message").textContent = message;
    $("#confirm-ok").textContent = okLabel;
    $("#confirm-modal").hidden = false;
    $("#confirm-ok").focus();
  });
}
function closeConfirm(result) {
  $("#confirm-modal").hidden = true;
  if (state.confirmResolve) state.confirmResolve(result);
  state.confirmResolve = null;
}
function promptDialog(title, message, initialValue) {
  return new Promise((resolve) => {
    state.promptResolve = resolve;
    $("#prompt-title").textContent = title;
    $("#prompt-message").textContent = message;
    $("#prompt-input").value = initialValue || "";
    $("#prompt-modal").hidden = false;
    $("#prompt-input").focus();
    $("#prompt-input").select();
  });
}
function closePrompt(result) {
  $("#prompt-modal").hidden = true;
  if (state.promptResolve) state.promptResolve(result);
  state.promptResolve = null;
}

/* ---------- Dati derivati ---------- */
function profileById(id) { return state.profiles.find((p) => p.id === id) || null; }
function teamNameById(id) {
  const p = profileById(id);
  return p ? (p.team_name || p.username) : "Squadra";
}
function interestsForPlayer(playerId) { return state.interests.filter((i) => i.player_id === playerId); }
function myInterest(playerId) {
  return state.profile ? state.interests.find((i) => i.player_id === playerId && i.admin_id === state.profile.id) : null;
}
function interestedTeamNames(playerId) {
  return interestsForPlayer(playerId).map((i) => teamNameById(i.admin_id))
    .sort((a, b) => a.localeCompare(b, "it"));
}
function rankedPlayers() {
  return state.players.map((player) => ({
    player, count: interestsForPlayer(player.id).length, teams: interestedTeamNames(player.id)
  })).sort((a, b) => b.count - a.count || a.player.name.localeCompare(b.player.name, "it"));
}

/* ---------- Rendering ---------- */
function renderHeader() {
  if (!state.profile || !$("#current-team")) return;
  $("#current-team").textContent = state.profile.team_name || state.profile.username;
  $("#current-role").textContent = isSuperAdmin() ? "Super Admin" : "Admin squadra";
  const badge = $("#market-badge");
  badge.textContent = marketOpen() ? "Mercato: APERTO" : "Mercato: CHIUSO";
  badge.className = "market-badge " + (marketOpen() ? "is-open" : "is-closed");
  const navAdmin = $("#nav-admin"); if (navAdmin) navAdmin.hidden = !isSuperAdmin();
  const adminState = $("#admin-market-state");
  if (adminState) adminState.textContent = marketOpen() ? "APERTO" : "CHIUSO";
  const openBtn = $("#market-open-button"); if (openBtn) openBtn.disabled = marketOpen();
  const closeBtn = $("#market-close-button"); if (closeBtn) closeBtn.disabled = !marketOpen();
}
function activityText(item) {
  const details = item.details || {};
  if (typeof details === "string") return details;
  if (details.message) return details.message;
  const actor = item.user_id ? teamNameById(item.user_id) : "Sistema";
  return actor + " — " + String(item.action || "attivita").replaceAll("_", " ");
}
function renderActivityInto(el, items) {
  if (!el) return;
  if (!items.length) {
    el.innerHTML = '<div class="empty-state"><p>Nessuna attivita registrata.</p></div>';
    return;
  }
  el.innerHTML = items.map((item) =>
    '<div class="activity-item"><p>' + escapeHtml(activityText(item)) + '</p><time>' +
    escapeHtml(formatDate(item.created_at)) + "</time></div>"
  ).join("");
}
function renderDashboard() {
  if (!$("#stat-players")) return;
  const ranked = rankedPlayers();
  const top = ranked.find((r) => r.count > 0);
  $("#stat-players").textContent = state.players.length;
  $("#stat-my-interests").textContent = state.profile
    ? state.interests.filter((i) => i.admin_id === state.profile.id).length : 0;
  $("#stat-total-interests").textContent = state.interests.length;
  $("#stat-top-player").textContent = top ? top.player.name : "—";
  $("#stat-top-player-note").textContent = top
    ? top.count + (top.count === 1 ? " squadra interessata" : " squadre interessate")
    : "Nessun interesse registrato";
  $("#dashboard-subtitle").textContent = marketOpen()
    ? "Mercato aperto: puoi manifestare o ritirare i tuoi interessi."
    : "Mercato chiuso: puoi consultare gli svincolati, gli interessi non sono modificabili.";
  const topList = ranked.filter((r) => r.count > 0).slice(0, 5);
  $("#dashboard-top-list").innerHTML = topList.length ? topList.map((r) =>
    '<div class="compact-row"><div><strong>' + escapeHtml(r.player.name) + '</strong><br><small>' +
    escapeHtml(ROLE_NAMES[r.player.role] || r.player.role) + " · " + escapeHtml(r.player.team) +
    '</small></div><span class="interest-count">' + r.count + "</span></div>"
  ).join("") : '<div class="empty-state"><p>Nessun interesse registrato.</p></div>';
  renderActivityInto($("#activity-list"), state.activity.slice(0, 10));
}
function filteredPlayers() {
  const q = normalizeKey(state.search);
  let list = state.players.filter((p) => {
    if (state.roleFilter !== "ALL" && p.role !== state.roleFilter) return false;
    if (!q) return true;
    return normalizeKey(p.name + " " + p.team).includes(q);
  });
  list = list.slice();
  if (state.sort === "quotation-desc") list.sort((a, b) => Number(b.quotation) - Number(a.quotation) || a.name.localeCompare(b.name, "it"));
  else if (state.sort === "quotation-asc") list.sort((a, b) => Number(a.quotation) - Number(b.quotation) || a.name.localeCompare(b.name, "it"));
  else if (state.sort === "interests-desc") list.sort((a, b) =>
    interestsForPlayer(b.id).length - interestsForPlayer(a.id).length || a.name.localeCompare(b.name, "it"));
  else list.sort((a, b) => a.name.localeCompare(b.name, "it"));
  return list;
}
function interestButtonHtml(player, extraClass = "") {
  const mine = Boolean(myInterest(player.id));
  const disabled = !marketOpen();
  const label = mine ? "RIMUOVI INTERESSE" : "MANIFESTA INTERESSE";
  const title = disabled ? "Mercato chiuso: interessi non modificabili" : label;
  return '<button type="button" class="btn btn-primary btn-interest ' + extraClass +
    (mine ? " is-active" : "") + '" data-action="toggle-interest" data-player-id="' +
    escapeHtml(player.id) + '" ' + (disabled ? "disabled" : "") + ' title="' + escapeHtml(title) + '">' +
    label + "</button>";
}
function renderPlayers() {
  if (!$("#players-grid")) return;
  const list = filteredPlayers();
  $("#players-count").textContent = list.length + (list.length === 1 ? " giocatore" : " giocatori") +
    (marketOpen() ? "" : " · Mercato chiuso");
  $("#players-empty").hidden = list.length > 0;
  $("#players-grid").innerHTML = list.map((player) => {
    const teams = interestedTeamNames(player.id);
    const mine = Boolean(myInterest(player.id));
    const chips = teams.length ? teams.map((name) =>
      '<span class="chip' + (state.profile && name === state.profile.team_name ? " is-mine" : "") + '">' +
      escapeHtml(name) + "</span>").join("") : '<span class="muted">Nessuna squadra interessata</span>';
    return '<article class="card player-card" data-action="open-player" data-player-id="' + escapeHtml(player.id) +
      '" tabindex="0" role="button" aria-label="Dettaglio ' + escapeHtml(player.name) + '">' +
      '<div class="player-top"><h3 class="player-name">' + escapeHtml(player.name) + '</h3>' +
      '<span class="role-badge role-' + escapeHtml(player.role) + '" title="' + escapeHtml(ROLE_NAMES[player.role] || player.role) + '">' + escapeHtml(player.role) + "</span></div>" +
      '<div class="player-meta">' +
      "<span>Ruolo: <strong>" + escapeHtml(ROLE_NAMES[player.role] || player.role) + " (" + escapeHtml(player.role) + ")</strong></span>" +
      "<span>Squadra di provenienza: <strong>" + escapeHtml(player.team) + "</strong></span>" +
      "<span>Quotazione: <strong>" + escapeHtml(formatQuotation(player.quotation)) + "</strong></span>" +
      '<span class="interest-count">' + teams.length + (teams.length === 1 ? " squadra interessata" : " squadre interessate") +
      (mine ? " · incluso te" : "") + "</span></div>" +
      '<div class="chip-list">' + chips + "</div>" +
      interestButtonHtml(player) + "</article>";
  }).join("");
}
function renderRanking() {
  if (!$("#ranking-list")) return;
  const ranked = rankedPlayers().filter((r) => r.count > 0);
  $("#ranking-empty").hidden = ranked.length > 0;
  $("#ranking-list").innerHTML = ranked.map((r, index) => {
    const chips = r.teams.map((name) =>
      '<span class="chip' + (state.profile && name === state.profile.team_name ? " is-mine" : "") + '">' +
      escapeHtml(name) + "</span>").join("");
    return '<div class="ranking-row"><div class="ranking-position">' + (index + 1) + '</div>' +
      '<div class="ranking-main"><strong><span class="role-badge role-badge-small role-' + escapeHtml(r.player.role) + '">' + escapeHtml(r.player.role) + '</span> ' + escapeHtml(r.player.name) + '</strong>' +
      "<p>" + escapeHtml(ROLE_NAMES[r.player.role] || r.player.role) + " (" + escapeHtml(r.player.role) + ") · " +
      escapeHtml(r.player.team) + " · Quotazione " + escapeHtml(formatQuotation(r.player.quotation)) + "</p>" +
      '<div class="chip-list">' + chips + '</div></div>' +
      '<div class="ranking-count" title="Squadre interessate">' + r.count + "</div></div>";
  }).join("");
}
function renderAdmin() {
  if (!isSuperAdmin() || !$("#admin-players-body")) return;
  const players = state.players.slice().sort((a, b) => a.name.localeCompare(b.name, "it"));
  $("#admin-players-empty").hidden = players.length > 0;
  $("#admin-players-body").innerHTML = players.map((p) =>
    "<tr><td><strong>" + escapeHtml(p.name) + "</strong></td><td><span class=\"role-badge role-badge-small role-" + escapeHtml(p.role) + "\">" + escapeHtml(p.role) + "</span></td><td>" +
    escapeHtml(p.team) + "</td><td>" + escapeHtml(formatQuotation(p.quotation)) + "</td><td>" +
    interestsForPlayer(p.id).length + '</td><td><div class="button-row">' +
    '<button class="btn btn-secondary btn-small" type="button" data-action="edit-player" data-player-id="' + escapeHtml(p.id) + '">Modifica</button>' +
    '<button class="btn btn-danger btn-small" type="button" data-action="delete-player" data-player-id="' + escapeHtml(p.id) + '">Elimina</button>' +
    "</div></td></tr>"
  ).join("");

  const teams = state.profiles.slice().sort((a, b) =>
    String(a.team_name).localeCompare(String(b.team_name), "it"));
  $("#teams-empty").hidden = teams.length > 0;
  $("#teams-list").innerHTML = teams.map((p) => {
    const isSuper = p.role === "super_admin";
    const actions = isSuper
      ? '<span class="muted">Account Super Admin</span>'
      : '<div class="team-actions">' +
        '<button class="btn btn-secondary btn-small" type="button" data-action="rename-team" data-profile-id="' + escapeHtml(p.id) + '">Rinomina</button>' +
        '<button class="btn btn-secondary btn-small" type="button" data-action="reset-team-password" data-profile-id="' + escapeHtml(p.id) + '">Reset password</button>' +
        (p.active
          ? '<button class="btn btn-danger btn-small" type="button" data-action="deactivate-team" data-profile-id="' + escapeHtml(p.id) + '">Disattiva</button>'
          : '<button class="btn btn-primary btn-small" type="button" data-action="reactivate-team" data-profile-id="' + escapeHtml(p.id) + '">Riattiva</button>') +
        "</div>";
    return '<div class="team-row"><div><strong>' + escapeHtml(p.team_name) + '</strong><br><small>' +
      escapeHtml(isSuper ? "Super Admin" : "Admin squadra") + '</small> ' +
      '<span class="status-pill' + (p.active ? "" : " is-inactive") + '">' + (p.active ? "Attivo" : "Disattivato") +
      "</span></div>" + actions + "</div>";
  }).join("");
  renderActivityInto($("#admin-activity-list"), state.activity);
}
function renderAll() {
  renderHeader(); renderDashboard(); renderPlayers(); renderRanking(); renderAdmin();
  const pm = $("#player-modal");
  if (state.modalPlayerId && pm && !pm.hidden) fillPlayerModal(state.modalPlayerId);
}
function showView(name) {
  if (name === "admin" && !isSuperAdmin()) name = "dashboard";
  if (name !== PAGE) { window.location.href = PAGE_FILES[name] || "dashboard.html"; return; }
  $$(".nav-item").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.view === name));
}

/* ---------- Caricamento dati ---------- */
async function loadProfile() {
  const { data, error } = await sb.from("profiles").select("*").eq("id", state.user.id).single();
  if (error) throw error;
  state.profile = data;
  return data;
}
async function loadAll() {
  const [players, interests, profiles, market, activity] = await Promise.all([
    sb.from("players").select("*").order("name", { ascending: true }),
    sb.from("interests").select("*").order("created_at", { ascending: true }),
    sb.from("profiles").select("*").order("team_name", { ascending: true }),
    sb.from("market_settings").select("*").eq("id", 1).single(),
    sb.from("activity_logs").select("*").order("created_at", { ascending: false }).limit(100)
  ]);
  for (const result of [players, interests, profiles, market, activity]) {
    if (result.error) throw result.error;
  }
  state.players = players.data || [];
  state.interests = interests.data || [];
  state.profiles = profiles.data || [];
  state.market = market.data || { is_open: false };
  state.activity = activity.data || [];
  renderAll();
}
function scheduleReload() {
  clearTimeout(state.reloadTimer);
  state.reloadTimer = setTimeout(async () => {
    if (!state.user) return;
    try { await loadAll(); }
    catch (error) { toast(friendlyError(error, "Aggiornamento in tempo reale non riuscito."), "error"); }
  }, 400);
}
function subscribeRealtime() {
  if (state.realtimeChannel) sb.removeChannel(state.realtimeChannel);
  const badge = $("#connection-badge");
  badge.textContent = "Realtime: connessione…";
  let channel = sb.channel("fanta-market");
  ["interests", "players", "market_settings", "activity_logs", "profiles"].forEach((table) => {
    channel = channel.on("postgres_changes",
      { event: "*", schema: "public", table }, scheduleReload);
  });
  state.realtimeChannel = channel.subscribe((status) => {
    if (status === "SUBSCRIBED") badge.textContent = "Realtime: attivo";
    else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      badge.textContent = "Realtime: errore, riconnessione…";
      toast("Connessione in tempo reale interrotta: Supabase sta riprovando. Puoi ricaricare la pagina se non si ripristina.", "error");
    } else badge.textContent = "Realtime: " + status.toLowerCase();
  });
}

/* ---------- Auth ---------- */
async function enterApp(logLogin) {
  await loadProfile();
  if (!state.profile.active) {
    await sb.auth.signOut();
    throw new Error("Account disattivato. Contatta il Super Admin.");
  }
  if (logLogin) {
    const { error } = await sb.rpc("log_login");
    if (error) console.warn("log_login non registrato", error);
  }
  if (PAGE === "login") { window.location.replace("dashboard.html"); return; }
  if (PAGE === "admin" && !isSuperAdmin()) { window.location.replace("dashboard.html"); return; }
  const appView = $("#app-view"); if (appView) appView.hidden = false;
  await loadAll();
  subscribeRealtime();
  showView(PAGE);
}
async function handleLogin(event) {
  event.preventDefault();
  const username = $("#login-username").value.trim();
  const password = $("#login-password").value; // esatta, maiuscole incluse
  const errorBox = $("#login-error");
  errorBox.hidden = true;
  if (!sb) {
    errorBox.textContent = "Supabase non e configurato: completa config.js seguendo il README.";
    errorBox.hidden = false;
    return;
  }
  if (!username || !password) {
    errorBox.textContent = "Inserisci nome squadra e password.";
    errorBox.hidden = false;
    return;
  }
  const email = window.FantaSupabase.teamNameToEmail(username);
  if (!email) {
    errorBox.textContent = "Nome squadra non valido.";
    errorBox.hidden = false;
    return;
  }
  setLoading(true, "Accesso in corso…");
  try {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    state.user = data.user;
    await enterApp(true);
    toast("Benvenuto, " + state.profile.team_name + ".", "success");
  } catch (error) {
    state.user = null; state.profile = null;
    errorBox.textContent = friendlyError(error, "Accesso non riuscito.");
    errorBox.hidden = false;
  } finally { setLoading(false); }
}
async function handleLogout() {
  setLoading(true, "Uscita…");
  try {
    if (state.realtimeChannel) await sb.removeChannel(state.realtimeChannel);
    await sb.auth.signOut();
  } catch (error) { console.warn(error); }
  state.user = null; state.profile = null; state.realtimeChannel = null;
  setLoading(false);
  window.location.replace("index.html");
}

/* ---------- Interessi e dettaglio ---------- */
async function toggleInterest(playerId, button) {
  if (!marketOpen()) { toast("Mercato chiuso: gli interessi non sono modificabili.", "error"); return; }
  if (state.busy) return;
  state.busy = true;
  if (button) button.disabled = true;
  try {
    const existing = myInterest(playerId);
    if (existing) {
      const { error } = await sb.from("interests").delete().eq("id", existing.id);
      if (error) throw error;
      state.interests = state.interests.filter((i) => i.id !== existing.id);
      toast("Interesse rimosso.", "success");
    } else {
      const { data, error } = await sb.from("interests")
        .insert({ player_id: playerId, admin_id: state.profile.id }).select().single();
      if (error) throw error;
      state.interests.push(data);
      toast("Interesse manifestato. Ricorda: non e un acquisto.", "success");
    }
    renderAll();
  } catch (error) {
    toast(friendlyError(error), "error");
    scheduleReload();
  } finally { state.busy = false; }
}
function fillPlayerModal(playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) { $("#player-modal").hidden = true; state.modalPlayerId = null; return; }
  const teams = interestedTeamNames(player.id);
  const modalRole = $("#modal-player-role");
  modalRole.textContent = (ROLE_NAMES[player.role] || player.role) + " (" + player.role + ")";
  modalRole.className = "eyebrow role-text role-" + player.role;
  $("#modal-player-name").textContent = player.name;
  $("#modal-player-team").textContent = player.team;
  $("#modal-player-quotation").textContent = formatQuotation(player.quotation);
  $("#modal-player-count").textContent = teams.length;
  $("#modal-player-teams").innerHTML = teams.length ? teams.map((name) =>
    '<span class="chip' + (state.profile && name === state.profile.team_name ? " is-mine" : "") + '">' +
    escapeHtml(name) + (state.profile && name === state.profile.team_name ? " (tu)" : "") + "</span>"
  ).join("") : '<span class="muted">Nessuna squadra interessata.</span>';
  const btn = $("#modal-interest-button");
  const mine = Boolean(myInterest(player.id));
  btn.textContent = mine ? "RIMUOVI INTERESSE" : "MANIFESTA INTERESSE";
  btn.classList.toggle("is-active", mine);
  btn.disabled = !marketOpen();
  btn.title = marketOpen() ? btn.textContent : "Mercato chiuso";
}
function openPlayer(playerId) {
  state.modalPlayerId = playerId;
  fillPlayerModal(playerId);
  $("#player-modal").hidden = false;
}

/* ---------- Immagine riepilogo interessi ---------- */
const ROLE_PLURALS = { P: "Portieri", D: "Difensori", C: "Centrocampisti", A: "Attaccanti" };
const ROLE_ORDER = ["P", "D", "C", "A"];
const ROLE_COLORS = {
  P: { main: "#f59e0b", dark: "#92400e", light: "#fff4d6", text: "#3a2400" },
  D: { main: "#16a34a", dark: "#166534", light: "#e7f6ec", text: "#ffffff" },
  C: { main: "#0284c7", dark: "#075985", light: "#e0f2fe", text: "#ffffff" },
  A: { main: "#dc2626", dark: "#991b1b", light: "#fee2e2", text: "#ffffff" }
};

function buildInterestsImageData(source) {
  const data = source || {};
  const players = Array.isArray(data.players) ? data.players : state.players;
  const interests = Array.isArray(data.interests) ? data.interests : state.interests;
  const profiles = Array.isArray(data.profiles) ? data.profiles : state.profiles;
  const market = data.market || state.market || { is_open: false };
  const teams = profiles.filter((p) => p && p.role === "admin");
  const playerById = new Map(players.map((p) => [p.id, p]));
  const teamById = new Map(teams.map((p) => [p.id, p]));
  const teamName = (profile) => String((profile && (profile.team_name || profile.username)) || "Squadra");
  const validInterests = interests.filter((i) => i && playerById.has(i.player_id) && teamById.has(i.admin_id));

  const playerEntries = players.map((player) => {
    const teamNames = validInterests
      .filter((i) => i.player_id === player.id)
      .map((i) => teamName(teamById.get(i.admin_id)))
      .sort((a, b) => a.localeCompare(b, "it"));
    return { player, count: teamNames.length, teams: teamNames };
  }).filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || String(a.player.name).localeCompare(String(b.player.name), "it"));

  const roleGroups = ROLE_ORDER.map((role) => ({
    role,
    label: ROLE_PLURALS[role],
    entries: playerEntries.filter((entry) => entry.player.role === role)
  }));

  const teamGroups = teams.map((profile) => {
    const followed = validInterests
      .filter((i) => i.admin_id === profile.id)
      .map((i) => playerById.get(i.player_id))
      .sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
        String(a.name).localeCompare(String(b.name), "it"));
    return { profile, name: teamName(profile), players: followed, count: followed.length };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "it"));

  return {
    generatedAt: data.generatedAt ? new Date(data.generatedAt) : new Date(),
    marketOpen: Boolean(market && market.is_open),
    totalInterests: validInterests.length,
    followedPlayers: playerEntries.length,
    activeTeams: teamGroups.filter((team) => team.count > 0).length,
    totalTeams: teamGroups.length,
    roleGroups,
    teamGroups
  };
}

function createInterestsImageCanvas(source, scaleOverride) {
  const report = buildInterestsImageData(source);
  const W = 1080;
  const M = 56;
  const CW = W - M * 2;
  const INK = "#04193a";
  const INK2 = "#0a2a5c";
  const ROYAL = "#1f6fe5";
  const SKY = "#8fc0ff";
  const GOLD = "#c9a24a";
  const PAPER = "#f3f6fb";
  const LINE = "#d8e1ef";
  const MUTED = "#5d6f8d";
  const DISPLAY = '"Arial Narrow", Arial, sans-serif';
  const BODY = 'Arial, Helvetica, sans-serif';
  const density = report.followedPlayers + report.totalInterests * 0.6;
  const S = scaleOverride || (density <= 42 ? 1 : density <= 75 ? 0.84 : density <= 110 ? 0.68 : density <= 160 ? 0.54 : 0.44);
  const fs = (size) => Math.max(10, Math.round(size * S));
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");

  function wrapText(text, maxWidth, font) {
    mctx.font = font;
    const words = String(text ?? "").split(/\s+/).filter(Boolean);
    if (!words.length) return [""];
    const lines = [];
    let line = "";
    const pushLongWord = (word) => {
      let chunk = "";
      for (const ch of word) {
        if (chunk && mctx.measureText(chunk + ch).width > maxWidth) {
          lines.push(chunk);
          chunk = ch;
        } else chunk += ch;
      }
      return chunk;
    };
    for (const word of words) {
      const candidate = line ? line + " " + word : word;
      if (mctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        if (line) lines.push(line);
        line = mctx.measureText(word).width > maxWidth ? pushLongWord(word) : word;
      }
    }
    if (line) lines.push(line);
    return lines;
  }

  // Prepara righe e altezze: il canvas finale ha altezza dinamica.
  for (const group of report.roleGroups) {
    group.interestCount = group.entries.reduce((sum, entry) => sum + entry.count, 0);
    for (const entry of group.entries) {
      const player = entry.player;
      const quotation = player.quotation === null || player.quotation === undefined || player.quotation === ""
        ? "" : "  •  Quotazione " + formatQuotation(player.quotation);
      entry.nameLines = wrapText(player.name || "Giocatore", 790, "700 " + fs(32) + "px " + BODY);
      entry.metaLines = wrapText((player.team || "Club non indicato") + quotation, 790, "400 " + fs(25) + "px " + BODY);
      entry.teamLines = wrapText("Interessate: " + entry.teams.join("  •  "), 790, "400 " + fs(26) + "px " + BODY);
      entry.height = Math.ceil((46 + entry.nameLines.length * 38 + 5 + entry.metaLines.length * 31 +
        7 + entry.teamLines.length * 33) * S);
    }
    group.height = Math.ceil((54 + 14) * S) + (group.entries.length
      ? group.entries.reduce((sum, entry) => sum + entry.height + Math.ceil(12 * S), 0)
      : Math.ceil((76 + 12) * S)) + Math.ceil(18 * S);
  }
  for (const team of report.teamGroups) {
    team.nameLines = wrapText(team.name, 740, "700 " + fs(32) + "px " + BODY);
    for (const player of team.players) {
      player._imageLines = wrapText(
        (player.name || "Giocatore") + "  ·  " + (player.team || "Club non indicato"),
        850, "600 " + fs(27) + "px " + BODY);
      player._imageHeight = Math.ceil((player._imageLines.length * 34 + 8) * S);
    }
    team.height = Math.ceil((48 + team.nameLines.length * 38 + 16) * S) + (team.players.length
      ? team.players.reduce((sum, player) => sum + player._imageHeight, 0)
      : Math.ceil(38 * S));
  }
  const footerText = "Manifestare interesse è solo una preferenza non vincolante: " +
    "non è un acquisto, non è un’assegnazione e non comporta alcun impegno d’asta.";
  const footerLines = wrapText(footerText, CW - 64, "400 " + fs(26) + "px " + BODY);
  const footerHeight = Math.ceil((64 + footerLines.length * 34) * S);

  const headerHeight = 262;
  const statsHeight = 126;
  const sectionTitleHeight = Math.round(68 * S);
  const totalHeight = Math.ceil(
    headerHeight + 26 + statsHeight + 38 +
    sectionTitleHeight + Math.ceil(22 * S) +
    report.roleGroups.reduce((sum, group) => sum + group.height, 0) +
    Math.ceil(26 * S) + sectionTitleHeight + Math.ceil(22 * S) +
    report.teamGroups.reduce((sum, team) => sum + team.height + Math.ceil(16 * S), 0) +
    Math.ceil(24 * S) + footerHeight + 52
  );

  if (totalHeight > 14500 && S > 0.34) {
    return createInterestsImageCanvas(source, Math.max(0.34, S * 14500 / totalHeight * 0.98));
  }
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = totalHeight;
  const ctx = canvas.getContext("2d");
  ctx.textBaseline = "top";

  function roundedRect(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
  }
  function drawLines(lines, x, y, lineHeight) {
    lines.forEach((line, index) => ctx.fillText(line, x, y + index * lineHeight));
    return y + lines.length * lineHeight;
  }
  function sectionTitle(text, y, rightText) {
    roundedRect(M, y, CW, sectionTitleHeight, 16);
    ctx.fillStyle = INK;
    ctx.fill();
    ctx.fillStyle = GOLD;
    ctx.fillRect(M + 18, y + 14 * S, 8, sectionTitleHeight - 28 * S);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 " + fs(36) + "px " + DISPLAY;
    ctx.textAlign = "left";
    ctx.fillText(text, M + 42, y + 15 * S);
    if (rightText) {
      ctx.font = "600 " + fs(23) + "px " + BODY;
      ctx.fillStyle = SKY;
      ctx.textAlign = "right";
      ctx.fillText(rightText, M + CW - 28, y + 21 * S);
      ctx.textAlign = "left";
    }
    return y + sectionTitleHeight + 22 * S;
  }

  // Sfondo e testata.
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, W, totalHeight);
  const gradient = ctx.createLinearGradient(0, 0, W, headerHeight);
  gradient.addColorStop(0, INK);
  gradient.addColorStop(1, INK2);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, W, headerHeight);
  ctx.fillStyle = "#009246"; ctx.fillRect(0, 0, W / 3, 8);
  ctx.fillStyle = "#ffffff"; ctx.fillRect(W / 3, 0, W / 3, 8);
  ctx.fillStyle = "#ce2b37"; ctx.fillRect((W / 3) * 2, 0, W / 3, 8);
  ctx.fillStyle = GOLD;
  ctx.fillRect(0, headerHeight - 6, W, 6);

  ctx.textAlign = "left";
  ctx.fillStyle = GOLD;
  ctx.font = "700 24px " + BODY;
  ctx.fillText("FANTA CASTRONUOVO  •  EDIZIONE 2026/2027", M, 38);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 64px " + DISPLAY;
  ctx.fillText("MERCATO SVINCOLATI", M, 72);
  ctx.font = "700 42px " + DISPLAY;
  ctx.fillStyle = SKY;
  ctx.fillText("RIEPILOGO INTERESSI", M, 142);
  const generatedLabel = new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome", day: "2-digit", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  }).format(report.generatedAt);
  ctx.font = "400 25px " + BODY;
  ctx.fillStyle = "#dbeafe";
  ctx.fillText("Generato il " + generatedLabel, M, 202);

  // Statistiche.
  let y = headerHeight + 26;
  ctx.save();
  ctx.shadowColor = "rgba(4,25,58,.14)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 8;
  roundedRect(M, y, CW, statsHeight, 18);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
  const stats = [
    { value: String(report.totalInterests), label: "INTERESSI TOTALI" },
    { value: String(report.followedPlayers), label: "GIOCATORI SEGUITI" },
    { value: report.activeTeams + " / " + report.totalTeams, label: "SQUADRE ATTIVE" },
    { value: report.marketOpen ? "APERTO" : "CHIUSO", label: "STATO MERCATO" }
  ];
  stats.forEach((stat, index) => {
    const colW = CW / 4;
    const x = M + colW * index;
    if (index > 0) {
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y + 22);
      ctx.lineTo(x, y + statsHeight - 22);
      ctx.stroke();
    }
    ctx.textAlign = "center";
    ctx.fillStyle = index === 3 ? (report.marketOpen ? "#15803d" : "#b91c1c") : INK;
    ctx.font = "700 " + (index === 3 ? 38 : 48) + "px " + DISPLAY;
    ctx.fillText(stat.value, x + colW / 2, y + 20);
    ctx.fillStyle = MUTED;
    ctx.font = "700 19px " + BODY;
    ctx.fillText(stat.label, x + colW / 2, y + 82);
  });
  ctx.textAlign = "left";
  y += statsHeight + 38;

  // Interessi per ruolo.
  y = sectionTitle("INTERESSI PER RUOLO", y, report.followedPlayers + " giocatori seguiti");
  for (const group of report.roleGroups) {
    const colors = ROLE_COLORS[group.role];
    roundedRect(M, y, 58 * S, 54 * S, 27 * S);
    ctx.fillStyle = colors.main;
    ctx.fill();
    ctx.fillStyle = colors.text;
    ctx.font = "700 " + fs(30) + "px " + DISPLAY;
    ctx.textAlign = "center";
    ctx.fillText(group.role, M + 29 * S, y + 11 * S);
    ctx.textAlign = "left";
    ctx.fillStyle = INK;
    ctx.font = "700 " + fs(36) + "px " + DISPLAY;
    ctx.fillText(group.label.toUpperCase(), M + 76 * S, y + 8 * S);
    ctx.textAlign = "right";
    ctx.fillStyle = MUTED;
    ctx.font = "600 " + fs(23) + "px " + BODY;
    ctx.fillText(group.entries.length + (group.entries.length === 1 ? " giocatore" : " giocatori") +
      "  •  " + group.interestCount + (group.interestCount === 1 ? " interesse" : " interessi"),
      M + CW, y + 14 * S);
    ctx.textAlign = "left";
    y += (54 + 14) * S;

    if (!group.entries.length) {
      roundedRect(M, y, CW, 76 * S, 16);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = MUTED;
      ctx.font = "italic 400 " + fs(26) + "px " + BODY;
      ctx.fillText("Nessun interesse", M + 30, y + 22 * S);
      y += (76 + 12) * S;
    }
    for (const entry of group.entries) {
      roundedRect(M, y, CW, entry.height, 16);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = colors.main;
      ctx.fillRect(M + 2, y + 14 * S, 10, entry.height - 28 * S);

      let textY = y + 22 * S;
      ctx.fillStyle = INK;
      ctx.font = "700 " + fs(32) + "px " + BODY;
      textY = drawLines(entry.nameLines, M + 34, textY, 38 * S) + 5 * S;
      ctx.fillStyle = MUTED;
      ctx.font = "400 " + fs(25) + "px " + BODY;
      textY = drawLines(entry.metaLines, M + 34, textY, 31 * S) + 7 * S;
      ctx.fillStyle = "#24365a";
      ctx.font = "400 " + fs(26) + "px " + BODY;
      drawLines(entry.teamLines, M + 34, textY, 33 * S);

      const pillW = Math.max(100, 112 * S);
      const pillX = M + CW - pillW - 22;
      roundedRect(pillX, y + 22 * S, pillW, 72 * S, 18);
      ctx.fillStyle = colors.light;
      ctx.fill();
      ctx.textAlign = "center";
      ctx.fillStyle = colors.dark;
      ctx.font = "700 " + fs(38) + "px " + DISPLAY;
      ctx.fillText(String(entry.count), pillX + pillW / 2, y + 27 * S);
      ctx.font = "700 " + fs(16) + "px " + BODY;
      ctx.fillText(entry.count === 1 ? "INTERESSE" : "INTERESSI", pillX + pillW / 2, y + 68 * S);
      ctx.textAlign = "left";
      y += entry.height + 12 * S;
    }
    y += 18 * S;
  }

  // Interessi per squadra.
  y += 8 * S;
  y = sectionTitle("INTERESSI PER SQUADRA", y, report.activeTeams + " squadre attive");
  for (const team of report.teamGroups) {
    roundedRect(M, y, CW, team.height, 18);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = GOLD;
    ctx.fillRect(M + 2, y + 16 * S, 8, team.height - 32 * S);

    ctx.fillStyle = INK;
    ctx.font = "700 " + fs(32) + "px " + BODY;
    let textY = drawLines(team.nameLines, M + 32, y + 24 * S, 38 * S) + 16 * S;

    const pillW = 154;
    const pillX = M + CW - pillW - 24;
    roundedRect(pillX, y + 22 * S, pillW, 58 * S, 29 * S);
    ctx.fillStyle = team.count ? "#e8eef8" : "#f1f5f9";
    ctx.fill();
    ctx.textAlign = "center";
    ctx.fillStyle = team.count ? INK : MUTED;
    ctx.font = "700 " + fs(25) + "px " + BODY;
    ctx.fillText(team.count + (team.count === 1 ? " interesse" : " interessi"), pillX + pillW / 2, y + 37 * S);
    ctx.textAlign = "left";

    if (!team.players.length) {
      ctx.fillStyle = MUTED;
      ctx.font = "italic 400 " + fs(26) + "px " + BODY;
      ctx.fillText("Nessun interesse registrato", M + 32, textY);
    }
    for (const player of team.players) {
      const colors = ROLE_COLORS[player.role] || ROLE_COLORS.C;
      ctx.beginPath();
      ctx.arc(M + 50, textY + 17 * S, 18 * S, 0, Math.PI * 2);
      ctx.fillStyle = colors.main;
      ctx.fill();
      ctx.fillStyle = colors.text;
      ctx.font = "700 " + fs(21) + "px " + DISPLAY;
      ctx.textAlign = "center";
      ctx.fillText(player.role || "?", M + 50, textY + 6 * S);
      ctx.textAlign = "left";
      ctx.fillStyle = INK;
      ctx.font = "600 " + fs(27) + "px " + BODY;
      drawLines(player._imageLines, M + 84, textY, 34 * S);
      textY += player._imageHeight;
    }
    y += team.height + 16 * S;
  }

  // Nota finale.
  y += 8 * S;
  roundedRect(M, y, CW, footerHeight, 18);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.fillStyle = GOLD;
  ctx.font = "700 " + fs(24) + "px " + BODY;
  ctx.fillText("NOTA", M + 32, y + 22 * S);
  ctx.fillStyle = "#ffffff";
  ctx.font = "400 " + fs(26) + "px " + BODY;
  drawLines(footerLines, M + 32, y + 56 * S, 34 * S);

  return canvas;
}

function interestsImageFilename(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date || new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return "fanta-castronuovo-interessi-" + value.year + "-" + value.month + "-" + value.day + ".png";
}

async function downloadInterestsImage(button) {
  if (state.downloadingImage) return;
  if (!sb) { toast("Supabase non è configurato: impossibile generare l’immagine.", "error"); return; }
  state.downloadingImage = true;
  const buttons = $$(".btn-download-image");
  const originalLabels = buttons.map((btn) => btn.textContent);
  buttons.forEach((btn) => {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Generazione immagine…";
  });
  try {
    await loadAll();
    const canvas = createInterestsImageCanvas();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Generazione PNG non riuscita.");
    const url = URL.createObjectURL(blob);
    const filename = interestsImageFilename(new Date());
    const link = document.createElement("a");
    if ("download" in link) {
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast("Immagine interessi generata: " + filename, "success");
    } else {
      const opened = window.open(url, "_blank");
      if (!opened) throw new Error("Download bloccato dal browser: consenti le finestre popup e riprova.");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast("Immagine aperta in una nuova scheda: salvala da lì.", "success");
    }
  } catch (error) {
    toast(friendlyError(error, "Generazione immagine non riuscita. Riprova."), "error");
  } finally {
    buttons.forEach((btn, index) => {
      btn.disabled = false;
      btn.removeAttribute("aria-busy");
      btn.textContent = originalLabels[index];
    });
    state.downloadingImage = false;
  }
}
window.FantaInterestsImage = {
  createCanvas: createInterestsImageCanvas,
  buildData: buildInterestsImageData,
  download: downloadInterestsImage
};


/* ---------- Admin: giocatori ---------- */
function resetPlayerForm() {
  $("#player-form").reset();
  $("#player-id").value = "";
  $("#player-form-title").textContent = "Aggiungi giocatore";
  $("#player-save-button").textContent = "Salva giocatore";
  $("#player-cancel-button").hidden = true;
}
function validatePlayerInput(input, excludeId) {
  if (!input.name || !input.team) return "Nome e squadra di provenienza sono obbligatori.";
  if (!["P", "D", "C", "A"].includes(input.role)) return "Ruolo non valido: usa P, D, C oppure A.";
  if (!Number.isFinite(input.quotation) || input.quotation < 0) return "Quotazione non valida.";
  const duplicate = state.players.some((p) => p.id !== excludeId &&
    normalizeKey(p.name) === normalizeKey(input.name) &&
    normalizeKey(p.team) === normalizeKey(input.team));
  if (duplicate) return "Giocatore duplicato: stesso nome e stessa squadra gia in elenco.";
  return "";
}
async function handlePlayerSubmit(event) {
  event.preventDefault();
  const id = $("#player-id").value || null;
  const input = {
    name: $("#player-name").value.trim(),
    role: $("#player-role").value,
    team: $("#player-team").value.trim(),
    quotation: Number(String($("#player-quotation").value).replace(",", "."))
  };
  const problem = validatePlayerInput(input, id);
  if (problem) { toast(problem, "error"); return; }
  setLoading(true, "Salvataggio giocatore…");
  try {
    const query = id
      ? sb.from("players").update(input).eq("id", id)
      : sb.from("players").insert(input);
    const { error } = await query;
    if (error) throw error;
    toast(id ? "Giocatore aggiornato." : "Giocatore aggiunto.", "success");
    resetPlayerForm();
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
async function deletePlayer(playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return;
  const ok = await confirmDialog("Eliminare il giocatore?",
    "Elimini " + player.name + " (" + player.team + ") e tutti gli interessi collegati. Operazione irreversibile.",
    "Elimina");
  if (!ok) return;
  setLoading(true, "Eliminazione…");
  try {
    const { error } = await sb.from("players").delete().eq("id", playerId);
    if (error) throw error;
    toast("Giocatore eliminato.", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
function parseCsv(text) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) return { rows: [], errors: ["File CSV vuoto."] };
  const delimiter = lines[0].includes(";") && !lines[0].includes(",") ? ";" : ",";
  const splitLine = (line) => {
    const cells = []; let cell = ""; let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delimiter) { cells.push(cell.trim()); cell = ""; }
      else cell += ch;
    }
    cells.push(cell.trim());
    return cells;
  };
  const header = splitLine(lines[0]).map(normalizeKey);
  const expected = ["nome", "ruolo", "squadra", "quotazione"];
  if (header.length < 4 || expected.some((h, i) => header[i] !== h)) {
    return { rows: [], errors: ["Intestazione CSV non valida. Attesa: Nome,Ruolo,Squadra,Quotazione"] };
  }
  const rows = []; const errors = [];
  lines.slice(1).forEach((line, index) => {
    const cells = splitLine(line);
    const rowNumber = index + 2;
    if (cells.length < 4) { errors.push("Riga " + rowNumber + ": colonne insufficienti."); return; }
    const input = {
      name: cells[0], role: String(cells[1] || "").trim().toUpperCase(),
      team: cells[2], quotation: Number(String(cells[3]).replace(",", "."))
    };
    const problem = validatePlayerInput(input, null) ||
      (rows.some((r) => normalizeKey(r.name) === normalizeKey(input.name) &&
        normalizeKey(r.team) === normalizeKey(input.team))
        ? "duplicato nel file CSV" : "");
    if (problem) errors.push("Riga " + rowNumber + " (" + (input.name || "senza nome") + "): " + problem);
    else rows.push(input);
  });
  return { rows, errors };
}
async function handleCsvImport(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const report = $("#csv-report");
  report.hidden = false;
  report.className = "alert";
  report.textContent = "Lettura CSV in corso…";
  try {
    const text = await file.text();
    const { rows, errors } = parseCsv(text);
    let inserted = 0;
    const insertErrors = [];
    for (const row of rows) {
      const { error } = await sb.from("players").insert(row);
      if (error) insertErrors.push(row.name + ": " + friendlyError(error));
      else inserted++;
    }
    const allErrors = errors.concat(insertErrors);
    report.className = "alert " + (allErrors.length ? "alert-warning" : "alert-success");
    report.innerHTML = "<strong>Importazione completata:</strong> " + inserted +
      " giocatori inseriti, " + allErrors.length + " righe saltate." +
      (allErrors.length ? "<br>" + allErrors.map(escapeHtml).join("<br>") : "");
    toast("CSV importato: " + inserted + " giocatori inseriti.", inserted ? "success" : "error");
    await loadAll();
  } catch (error) {
    report.className = "alert alert-error";
    report.textContent = friendlyError(error, "Importazione CSV non riuscita.");
  }
}
function exportCsv() {
  const escapeCell = (v) => '"' + String(v ?? "").replaceAll('"', '""') + '"';
  const lines = ["Nome,Ruolo,Squadra,Quotazione"].concat(
    state.players.slice().sort((a, b) => a.name.localeCompare(b.name, "it"))
      .map((p) => [p.name, p.role, p.team, p.quotation].map(escapeCell).join(","))
  );
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "fanta-castronuovo-svincolati.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
  toast("Elenco esportato in CSV.", "success");
}

/* ---------- Admin: mercato, reset, squadre ---------- */
async function setMarket(isOpen) {
  const ok = await confirmDialog(isOpen ? "Aprire il mercato?" : "Chiudere il mercato?",
    isOpen ? "Le squadre potranno manifestare e ritirare interessi."
           : "Le squadre potranno consultare, ma non modificare gli interessi.",
    isOpen ? "Apri mercato" : "Chiudi mercato");
  if (!ok) return;
  setLoading(true, "Aggiornamento mercato…");
  try {
    const { error } = await sb.from("market_settings")
      .update({ is_open: isOpen, updated_by: state.profile.id }).eq("id", 1);
    if (error) throw error;
    toast(isOpen ? "Mercato aperto." : "Mercato chiuso.", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
async function resetInterests() {
  const ok = await confirmDialog("Resettare tutti gli interessi?",
    "Verranno azzerati " + state.interests.length + " interessi di tutte le squadre. Operazione irreversibile.",
    "Resetta tutto");
  if (!ok) return;
  setLoading(true, "Reset interessi…");
  try {
    const { error } = await sb.from("interests").delete()
      .neq("id", "00000000-0000-0000-0000-000000000000");
    if (error) throw error;
    toast("Tutti gli interessi sono stati azzerati.", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
async function callAdminTeams(body) {
  const { data, error } = await sb.functions.invoke("admin-teams", { body });
  if (error) {
    let message = error.message || "Edge Function admin-teams non riuscita.";
    try {
      if (error.context && typeof error.context.json === "function") {
        const payload = await error.context.json();
        if (payload && payload.error) message = payload.error;
      }
    } catch (_) { /* mantieni il messaggio originale */ }
    throw new Error(message);
  }
  if (data && data.error) throw new Error(data.error);
  return data;
}
async function handleTeamCreate(event) {
  event.preventDefault();
  const teamName = $("#team-name").value.trim();
  if (!teamName) { toast("Inserisci il nome della squadra.", "error"); return; }
  setLoading(true, "Creazione account squadra…");
  try {
    await callAdminTeams({ action: "create_team", team_name: teamName });
    $("#team-form").reset();
    toast("Squadra creata: " + teamName + ". Username e password coincidono con il nome squadra.", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
async function teamAction(action, profileId) {
  const profile = profileById(profileId);
  if (!profile) return;
  try {
    if (action === "rename-team") {
      const newName = await promptDialog("Rinomina squadra",
        "Username e password diventeranno il nuovo nome esatto della squadra.", profile.team_name);
      if (!newName || !newName.trim() || newName.trim() === profile.team_name) return;
      setLoading(true, "Rinomina squadra…");
      await callAdminTeams({ action: "update_team", profile_id: profileId, team_name: newName.trim() });
      toast("Squadra rinominata in " + newName.trim() + ".", "success");
    } else if (action === "reset-team-password") {
      const ok = await confirmDialog("Reimpostare la password?",
        "La password di " + profile.team_name + " tornera a coincidere esattamente con il nome squadra.",
        "Reimposta password");
      if (!ok) return;
      setLoading(true, "Reset password…");
      await callAdminTeams({ action: "reset_password", profile_id: profileId });
      toast("Password reimpostata per " + profile.team_name + ".", "success");
    } else if (action === "deactivate-team" || action === "reactivate-team") {
      const deactivate = action === "deactivate-team";
      const ok = await confirmDialog(deactivate ? "Disattivare la squadra?" : "Riattivare la squadra?",
        deactivate ? profile.team_name + " non potra piu accedere al portale."
                   : profile.team_name + " potra di nuovo accedere al portale.",
        deactivate ? "Disattiva" : "Riattiva");
      if (!ok) return;
      setLoading(true, deactivate ? "Disattivazione…" : "Riattivazione…");
      await callAdminTeams({ action: deactivate ? "deactivate_team" : "reactivate_team", profile_id: profileId });
      toast(deactivate ? "Squadra disattivata." : "Squadra riattivata.", "success");
    }
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}

/* ---------- Eventi ---------- */
function bindEvents() {
  on("#login-form", "submit", handleLogin);
  on("#logout-button", "click", handleLogout);
  $$(".btn-download-image").forEach((btn) => btn.addEventListener("click", () => downloadInterestsImage(btn)));
  $$(".nav-item").forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.view)));
  $$("[data-goto]").forEach((btn) => btn.addEventListener("click", () => showView(btn.dataset.goto)));
  on("#player-search", "input", (e) => { state.search = e.target.value; renderPlayers(); });
  $$("[data-role-filter]").forEach((btn) => btn.addEventListener("click", () => {
    state.roleFilter = btn.dataset.roleFilter;
    $$("[data-role-filter]").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderPlayers();
  }));
  on("#player-sort", "change", (e) => { state.sort = e.target.value; renderPlayers(); });

  document.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-action]");
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const playerId = actionEl.dataset.playerId;
    if (action === "toggle-interest") {
      event.stopPropagation();
      toggleInterest(playerId, actionEl);
    } else if (action === "open-player") {
      if (event.target.closest("button")) return;
      openPlayer(playerId);
    } else if (action === "edit-player") {
      const p = state.players.find((x) => x.id === playerId);
      if (!p) return;
      $("#player-id").value = p.id;
      $("#player-name").value = p.name;
      $("#player-role").value = p.role;
      $("#player-team").value = p.team;
      $("#player-quotation").value = p.quotation;
      $("#player-form-title").textContent = "Modifica giocatore";
      $("#player-save-button").textContent = "Salva modifiche";
      $("#player-cancel-button").hidden = false;
      $("#player-name").focus();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (action === "delete-player") {
      deletePlayer(playerId);
    } else if (["rename-team", "reset-team-password", "deactivate-team", "reactivate-team"].includes(action)) {
      teamAction(action, actionEl.dataset.profileId);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const pm = $("#player-modal"); if (pm) pm.hidden = true;
      const cm = $("#confirm-modal"); if (cm && !cm.hidden) closeConfirm(false);
      const prm = $("#prompt-modal"); if (prm && !prm.hidden) closePrompt(null);
    }
    if (event.key === "Enter" && event.target.matches(".player-card")) {
      openPlayer(event.target.dataset.playerId);
    }
  });
  $$("[data-close-modal]").forEach((el) => el.addEventListener("click", () => {
    const pm = $("#player-modal"); if (pm) pm.hidden = true; state.modalPlayerId = null;
  }));
  on("#modal-interest-button", "click", (e) => {
    if (state.modalPlayerId) toggleInterest(state.modalPlayerId, e.currentTarget);
  });
  on("#confirm-cancel", "click", () => closeConfirm(false));
  on("#confirm-ok", "click", () => closeConfirm(true));
  $$("[data-close-confirm]").forEach((el) => el.addEventListener("click", () => closeConfirm(false)));
  on("#prompt-cancel", "click", () => closePrompt(null));
  $$("[data-close-prompt]").forEach((el) => el.addEventListener("click", () => closePrompt(null)));
  on("#prompt-form", "submit", (e) => {
    e.preventDefault();
    closePrompt($("#prompt-input").value);
  });

  on("#player-form", "submit", handlePlayerSubmit);
  on("#player-cancel-button", "click", resetPlayerForm);
  on("#csv-file", "change", handleCsvImport);
  on("#export-csv-button", "click", exportCsv);
  on("#market-open-button", "click", () => setMarket(true));
  on("#market-close-button", "click", () => setMarket(false));
  on("#reset-interests-button", "click", resetInterests);
  on("#team-form", "submit", handleTeamCreate);
  on("#refresh-logs-button", "click", async () => {
    setLoading(true, "Aggiornamento registro…");
    try { await loadAll(); toast("Registro aggiornato.", "success"); }
    catch (error) { toast(friendlyError(error), "error"); }
    finally { setLoading(false); }
  });
}

/* ---------- Avvio ---------- */
async function init() {
  bindEvents();
  if (!window.FantaSupabase || !window.FantaSupabase.isConfigured() || !sb) {
    const cw = $("#config-warning"); if (cw) cw.hidden = false;
    return;
  }
  setLoading(true, "Verifica sessione…");
  try {
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    if (data.session && data.session.user) {
      state.user = data.session.user;
      await enterApp(false);
    } else if (PAGE !== "login") {
      window.location.replace("index.html");
    }
  } catch (error) {
    console.warn(error);
    if (PAGE !== "login") { window.location.replace("index.html"); return; }
    const le = $("#login-error");
    if (le) { le.textContent = friendlyError(error, "Sessione non valida. Accedi di nuovo."); le.hidden = false; }
  } finally { setLoading(false); }
}
document.addEventListener("DOMContentLoaded", init);
