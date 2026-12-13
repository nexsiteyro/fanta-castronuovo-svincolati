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
