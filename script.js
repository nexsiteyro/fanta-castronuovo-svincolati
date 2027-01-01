"use strict";
/* PORTALE INTERATTIVO FANTA CASTRONUOVO
   Frontend vanilla. I permessi reali sono imposti da RLS lato Supabase:
   i controlli qui servono solo a mostrare/nascondere le azioni. */

const sb = window.FantaSupabase ? window.FantaSupabase.client : null;
const state = {
  user: null, profile: null, players: [], interests: [], profiles: [],
  market: { is_open: false }, activity: [],
  roleFilter: "ALL", search: "", sort: "name",
  modalPlayerId: null, realtimeChannel: null, reloadTimer: null,
  confirmResolve: null, promptResolve: null, busy: false,
  rosterPlayers: [], teamCredits: [], rostersAvailable: false,
  tradeFactors: [], tradeAvailability: [], factorsAvailable: false, lastSync: null, lineupStatus: [],
  tradeInitialized: false, lastTradeResult: null, loadSequence: 0,
  systemStatus: "loading",
  freeAgentStats: [], freeAgentStatsAvailable: false,
  comparatorStatus: "ALL", comparatorRole: "ALL", comparatorSearchA: "", comparatorSearchB: "",
  comparatorA: "", comparatorB: "", comparatorInitialized: false, lastComparator: null,
  auctions: [], auctionParticipants: [], auctionPresence: [], auctionBids: [], auctionEvents: [],
  playerMarketStates: [], directPurchases: [], marketAutomationAvailable: false,
  autoAuctionPreview: null, autoAuctionPreviewAvailable: false,
  auctionsAvailable: false, selectedAuctionId: new URLSearchParams(window.location.search).get("asta"),
  auctionBusy: false, auctionServerOffsetMs: 0, auctionHeartbeatTimer: null, auctionClockTimer: null,
  auctionScheduleSignature: "", lastAuctionPollLoad: 0,
  purchaseSummary: null, purchaseLimitAvailable: false, purchaseTeamId: null,
  completedTeamFilter: "", completedTypeFilter: "", purchaseClockTimer: null,
  lastSlotWarnedAuctionIds: new Set()
};
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const ROLE_NAMES = { P: "Portiere", D: "Difensore", C: "Centrocampista", A: "Attaccante" };
const PAGE = document.body.dataset.page || "login";
/* Versione Home coerente con script.js?v=52: evita che il redirect post-login
   o i link Home riusino una dashboard.html precedente dalla cache browser. */
const HOME_URL = "dashboard.html?v=52";
const PAGE_FILES = { dashboard: HOME_URL, players: "svincolati.html?v=52", ranking: "classifica.html?v=52", auctions: "aste.html?v=52", purchases: "acquisti.html?v=52", comparator: "comparatore.html?v=52", analysis: "analisi-squadra.html?v=52", notifications: "notifiche.html?v=52", admin: "admin.html?v=52" };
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
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit",
    minute: "2-digit", timeZone: "Europe/Rome"
  });
}
function formatAuctionDateTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("it-IT", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    timeZone: "Europe/Rome"
  }).formatToParts(d);
  const part = (type) => {
    const found = parts.find((row) => row.type === type);
    return found ? found.value : "";
  };
  return part("weekday") + " " + part("day") + " " + part("month") + " " +
    part("year") + " alle " + part("hour") + ":" + part("minute");
}
function auctionProposerText(auction) {
  if (!auction || !auction.schedule_proposed_by_team_name) return "";
  if (!["proposed","manual"].includes(auction.scheduling_mode)) return "";
  if (auction.status === "cancelled") return "";
  return "Data proposta/spostata da " + auction.schedule_proposed_by_team_name +
    (auction.schedule_proposed_at ? " il " + formatDate(auction.schedule_proposed_at) : "") + ".";
}
function auctionForPlayer(playerId) {
  return state.auctions.find((row) => row.player_id === playerId &&
    ["scheduled","waiting","live","paused","awaiting_validation"].includes(row.status)) || null;
}
function canProposeAuctionDate(playerId) {
  if (!state.profile || !playerId) return false;
  const player = state.players.find((row) => row.id === playerId);
  if (!player || !playerIsAvailable(player)) return false;
  if (interestsForPlayer(playerId).length < 2) return false;
  const auction = auctionForPlayer(playerId);
  if (auction && (!["scheduled","waiting"].includes(auction.status) || auction.started_at)) return false;
  if (isSuperAdmin()) return true;
  if (myInterest(playerId)) return true;
  return Boolean(auction && state.auctionParticipants.some((row) =>
    row.auction_id === auction.id && row.profile_id === state.profile.id &&
    row.status === "active"));
}
function auctionProposalHtml(playerId, context) {
  if (!canProposeAuctionDate(playerId)) return "";
  const key = String(context || "player") + "-" + playerId;
  const times = ['<option value="">Primo slot libero dalle 21:00</option>'];
  for (let minutes = 21 * 60; minutes <= 22 * 60 + 50; minutes += 10) {
    const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
    const mm = String(minutes % 60).padStart(2, "0");
    times.push('<option value="' + hh + ':' + mm + '">' + hh + ':' + mm + '</option>');
  }
  return '<div class="auction-proposal" data-proposal-key="' + escapeHtml(key) + '">' +
    '<strong>Proponi data asta</strong>' +
    '<p class="form-hint">Solo nei giorni senza Serie A dal 01/01/2027 (1, 4, 8, 12, 13, 14, 19, 20, 21, 26, 27 e 28 gennaio, 2 e 3 febbraio 2027; dopo il 3 febbraio martedì, mercoledì o giovedì), fascia 21:00–22:50. ' +
    'Confermando, l’asta si sposta subito alla data indicata, senza approvazione, e tutti vedranno chi l’ha proposta.</p>' +
    '<div class="auction-proposal-row">' +
    '<label>Data<input type="date" min="2027-01-01" data-proposal-date aria-label="Data proposta asta"></label>' +
    '<label>Ora<select data-proposal-time aria-label="Ora proposta asta">' + times.join("") + '</select></label>' +
    '<button class="btn btn-secondary" type="button" data-auction-action="propose-date" ' +
    'data-player-id="' + escapeHtml(playerId) + '" ' + (state.auctionBusy ? 'disabled' : '') +
    '>Sposta asta</button></div></div>';
}
function isSuperAdmin() { return state.profile && state.profile.role === "super_admin"; }
function marketOpen() { return Boolean(state.market && state.market.is_open); }
function purchasesOpenAt() {
  const value = state.market && state.market.purchases_open_at;
  const date = value ? new Date(value) : new Date("2027-01-01T00:00:00+01:00");
  return Number.isNaN(date.getTime()) ? new Date("2027-01-01T00:00:00+01:00") : date;
}
function purchasesAreOpen(now = new Date()) { return now >= purchasesOpenAt(); }
function autoAuctionsEnabled() {
  return !state.market || state.market.auto_auctions_enabled !== false;
}
function purchaseLimit() {
  const raw = state.market && state.market.max_purchases_per_team !== undefined
    ? state.market.max_purchases_per_team
    : state.purchaseSummary && state.purchaseSummary.limit;
  const value = Number(raw === undefined || raw === null ? 6 : raw);
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 6;
}
function purchaseCountsFor(profileId) {
  const limit = purchaseLimit();
  const summaryTeam = state.purchaseSummary && Array.isArray(state.purchaseSummary.teams)
    ? state.purchaseSummary.teams.find((row) => row.profile_id === profileId)
    : null;
  if (summaryTeam) {
    const completed = Number(summaryTeam.completed || 0);
    const reserved = Number(summaryTeam.reserved || 0);
    return {
      profile_id: profileId, team_name: summaryTeam.team_name || teamNameById(profileId),
      limit, direct_completed: Number(summaryTeam.direct_completed || 0),
      auction_completed: Number(summaryTeam.auction_completed || 0),
      completed, pending_reserved: Number(summaryTeam.pending_reserved || 0),
      leading_reserved: Number(summaryTeam.leading_reserved || 0), reserved,
      occupied: Number(summaryTeam.occupied ?? (completed + reserved)),
      remaining: Math.max(0, limit - Number(summaryTeam.occupied ?? (completed + reserved)))
    };
  }
  const directCompleted = state.directPurchases.filter((row) =>
    row.profile_id === profileId && row.status === "active").length;
  const auctionCompleted = state.auctions.filter((row) =>
    row.winner_profile_id === profileId && row.status === "validated" &&
    row.outcome === "sold").length;
  const pendingReserved = state.auctions.filter((row) =>
    row.leader_profile_id === profileId && row.status === "awaiting_validation").length;
  const leadingReserved = state.auctions.filter((row) =>
    row.leader_profile_id === profileId && ["live","paused"].includes(row.status)).length;
  const completed = directCompleted + auctionCompleted;
  const reserved = pendingReserved + leadingReserved;
  const occupied = completed + reserved;
  return { profile_id: profileId, team_name: teamNameById(profileId), limit,
    direct_completed: directCompleted, auction_completed: auctionCompleted,
    completed, pending_reserved: pendingReserved, leading_reserved: leadingReserved,
    reserved, occupied, remaining: Math.max(0, limit - occupied) };
}
function myPurchaseCounts() {
  return state.profile ? purchaseCountsFor(state.profile.id) : purchaseCountsFor(null);
}
function purchaseLimitCompleted(counts) {
  return Boolean(counts) && counts.completed >= counts.limit;
}
function purchaseSlotsFull(counts) {
  return Boolean(counts) && counts.occupied >= counts.limit;
}
function purchaseCountsText(counts) {
  return "Acquisti " + counts.completed + "/" + counts.limit +
    " completati · " + counts.reserved + " riservati · " +
    counts.remaining + (counts.remaining === 1 ? " posto libero" : " posti liberi");
}
function purchaseLimitBlockMessage(counts) {
  if (purchaseLimitCompleted(counts)) {
    return "Limite acquisti completato: " + counts.completed + "/" + counts.limit +
      ". Non puoi più manifestare interessi, partecipare ad aste o acquistare altri giocatori.";
  }
  if (purchaseSlotsFull(counts)) {
    return "Ultimo posto acquisti già occupato o riservato: " + counts.completed +
      " completati + " + counts.reserved + " riservati su " + counts.limit +
      ". Non puoi acquistare, aggiungerti a nuove aste o fare offerte finché un posto non si libera.";
  }
  return "";
}
function lastPurchaseSlotWarning(counts, actionText) {
  const completesLimit = counts.completed + 1 >= counts.limit && counts.reserved === 0;
  return {
    title: completesLimit ? "ATTENZIONE: ultimo acquisto disponibile" :
      "ATTENZIONE: stai occupando l’ultimo posto acquisti",
    message: actionText + " " + (completesLimit
      ? "Procedendo, la tua società completerà " + counts.limit + "/" + counts.limit +
        " acquisti e non potrà più manifestare interessi, partecipare ad aste o acquistare altri giocatori. Gli interessi residui e le partecipazioni ad aste non iniziate verranno rimossi automaticamente."
      : "Procedendo occuperai l’ultimo posto disponibile (" + counts.completed +
        " completati + " + (counts.reserved + 1) + " riservati su " + counts.limit +
        "). Se anche il posto riservato si completerà, arriverai a " + counts.limit + "/" +
        counts.limit + " e non potrai più manifestare interessi, partecipare ad aste o acquistare altri giocatori.")
  };
}
function playerIsAvailable(player) {
  return Boolean(player) && player.market_status !== "acquired";
}
function availablePlayers() { return state.players.filter(playerIsAvailable); }
function playerMarketState(playerId) {
  return state.playerMarketStates.find((row) => row.player_id === playerId) || null;
}
function directPurchaseForPlayer(playerId) {
  return state.directPurchases.find((row) =>
    row.player_id === playerId && row.status === "active") || null;
}
function directEligibleAt(playerId) {
  const marketState = playerMarketState(playerId);
  if (!marketState || marketState.interest_count !== 1 || !marketState.single_since) return null;
  const open = purchasesOpenAt().getTime();
  const singleSince = new Date(marketState.single_since).getTime();
  // Interessi già unici a dicembre: acquistabili dal 01/01/2027.
  // Chi diventa unico dopo l'apertura attende 2 giorni, come il reset.
  const candidates = [open, singleSince < open ? open : singleSince + 2 * 24 * 60 * 60 * 1000];
  if (marketState.direct_reset_at) {
    candidates.push(new Date(marketState.direct_reset_at).getTime() + 2 * 24 * 60 * 60 * 1000);
  }
  return new Date(Math.max(...candidates));
}
const AUCTION_ALLOWED_DAYS = ["2027-01-01","2027-01-04","2027-01-08","2027-01-12","2027-01-13","2027-01-14","2027-01-19","2027-01-20","2027-01-21","2027-01-26","2027-01-27","2027-01-28","2027-02-02","2027-02-03"];
function auctionDayAllowed(dateString) {
  if (!dateString || dateString < "2027-01-01") return false;
  if (dateString <= "2027-02-03") return AUCTION_ALLOWED_DAYS.includes(dateString);
  const weekday = new Date(dateString + 'T12:00:00').getDay();
  return [2,3,4].includes(weekday);
}
function directPurchaseInfo(player) {
  const interests = interestsForPlayer(player.id);
  const marketState = playerMarketState(player.id);
  const eligibleAt = directEligibleAt(player.id);
  const soleProfileId = marketState && marketState.single_profile_id
    ? marketState.single_profile_id
    : (interests.length === 1 ? interests[0].admin_id : null);
  const mine = Boolean(state.profile && soleProfileId === state.profile.id);
  const openAuction = state.auctions.find((auction) =>
    auction.player_id === player.id &&
    ["scheduled","waiting","live","paused","awaiting_validation"].includes(auction.status)) || null;
  const counts = soleProfileId ? purchaseCountsFor(soleProfileId) : null;
  const limitBlocked = Boolean(counts && purchaseSlotsFull(counts));
  const eligible = Boolean(playerIsAvailable(player) && interests.length === 1 && mine &&
    eligibleAt && new Date() >= eligibleAt && purchasesAreOpen() && marketOpen() &&
    !openAuction && !limitBlocked);
  return { interests, marketState, eligibleAt, soleProfileId, mine, openAuction,
    eligible, counts, limitBlocked };
}
function formatCountdownUntil(date) {
  if (!date) return "";
  const ms = date.getTime() - Date.now();
  if (ms <= 0) return "disponibile ora";
  const minutes = Math.ceil(ms / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return "tra " + days + (days === 1 ? " giorno" : " giorni") +
    (hours ? " e " + hours + "h" : "");
  if (hours > 0) return "tra " + hours + "h" + (mins ? " " + mins + "m" : "");
  return "tra " + mins + " minuti";
}
const AUTO_AUCTIONS_FIRST_AT = new Date("2027-01-08T21:00:00+01:00");
function autoAuctionPreviewItems() {
  const items = state.autoAuctionPreview && Array.isArray(state.autoAuctionPreview.items)
    ? state.autoAuctionPreview.items : [];
  if (!items.some((item) => new Date(item.predicted_at) < AUTO_AUCTIONS_FIRST_AT)) return items;
  // Difesa v46: nessuna previsione automatica prima di venerdì 08/01/2027
  // 21:00, anche se una preview backend vecchia restituisce il 01/01.
  // Le proposte già programmate restano occupate e non vengono spostate.
  const occupied = new Set(state.auctions
    .filter((auction) => ["scheduled","waiting","live","paused","awaiting_validation"].includes(auction.status))
    .map((auction) => new Date(auction.scheduled_at).getTime()));
  items.filter((item) => new Date(item.predicted_at) >= AUTO_AUCTIONS_FIRST_AT)
    .forEach((item) => occupied.add(new Date(item.predicted_at).getTime()));
  const days = AUCTION_ALLOWED_DAYS.filter((day) => day >= "2027-01-08");
  let dayIndex = 0;
  let slotIndex = 0;
  const nextSlot = () => {
    while (dayIndex < days.length) {
      while (slotIndex < 12) {
        const minutes = 21 * 60 + slotIndex * 10;
        const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
        const mm = String(minutes % 60).padStart(2, "0");
        const slot = new Date(days[dayIndex] + "T" + hh + ":" + mm + ":00+01:00");
        slotIndex += 1;
        if (!occupied.has(slot.getTime())) {
          occupied.add(slot.getTime());
          return slot;
        }
      }
      dayIndex += 1;
      slotIndex = 0;
    }
    return AUTO_AUCTIONS_FIRST_AT;
  };
  return items.map((item) => new Date(item.predicted_at) < AUTO_AUCTIONS_FIRST_AT
    ? { ...item, predicted_at: nextSlot().toISOString() }
    : item).sort((a, b) => new Date(a.predicted_at) - new Date(b.predicted_at));
}
function autoAuctionPreviewForPlayer(playerId) {
  return autoAuctionPreviewItems().find((row) => row.player_id === playerId) || null;
}
function autoAuctionBlockedForPlayer(playerId) {
  const blocked = state.autoAuctionPreview &&
    Array.isArray(state.autoAuctionPreview.blocked)
    ? state.autoAuctionPreview.blocked : [];
  return blocked.find((row) => row.player_id === playerId) || null;
}
function autoAuctionBlockedText(blocked) {
  if (!blocked) return "";
  if (blocked.reason === "automation_disabled") {
    return "programmazione automatica disattivata: il SUPER ADMIN programmerà l’asta manualmente.";
  }
  if (blocked.reason === "suppressed_by_super_admin") {
    return "programmazione automatica sospesa dal SUPER ADMIN: nessuna data automatica prevista finché non interviene manualmente o cambiano gli interessi.";
  }
  if (blocked.reason === "insufficient_eligible_teams") {
    return "data non ancora prevista: servono almeno due società interessate con un posto acquisti libero (ora " +
      blocked.eligible_count + ").";
  }
  if (blocked.reason === "already_acquired") {
    return "giocatore già acquistato: nessuna asta automatica prevista.";
  }
  return "data automatica non ancora prevista.";
}
function autoAuctionStatusText(player) {
  const auction = state.auctions.find((row) =>
    row.player_id === player.id &&
    ["scheduled","waiting","live","paused","awaiting_validation"].includes(row.status));
  if (auction) {
    return (auction.is_recovery ? "Recupero programmato: " : "Asta programmata: ") +
      formatAuctionDateTime(auction.scheduled_at) + "." +
      (auctionProposerText(auction) ? " " + auctionProposerText(auction) : "");
  }
  if (!autoAuctionsEnabled()) {
    return "Programmazione automatica disattivata: il SUPER ADMIN programmerà l’asta manualmente.";
  }
  const preview = autoAuctionPreviewForPlayer(player.id);
  if (preview) {
    return "Asta automatica prevista: " +
      formatAuctionDateTime(preview.predicted_at) +
      ". Data prevista in base agli interessi attuali; può cambiare se cambiano gli interessi, se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla.";
  }
  const blocked = autoAuctionBlockedForPlayer(player.id);
  if (blocked) return "Asta automatica: " + autoAuctionBlockedText(blocked);
  return state.autoAuctionPreviewAvailable
    ? "Asta automatica: data prevista in aggiornamento in base agli interessi attuali."
    : "Asta automatica: data prevista in caricamento.";
}
function marketStatusHtml(player, compact = false) {
  if (!playerIsAvailable(player)) {
    return '<div class="market-status is-acquired"><strong>Già acquistato</strong>' +
      (player.acquired_team_name ? ' da ' + escapeHtml(player.acquired_team_name) : '') +
      (player.acquisition_price ? ' · ' + escapeHtml(player.acquisition_price) + ' crediti' : '') + '</div>';
  }
  const info = directPurchaseInfo(player);
  if (info.interests.length === 1) {
    const team = info.soleProfileId ? teamNameById(info.soleProfileId) : "La società interessata";
    const when = info.eligibleAt ? formatDate(info.eligibleAt) : "data da confermare";
    const countdown = info.eligibleAt ? formatCountdownUntil(info.eligibleAt) : "";
    return '<div class="market-status is-direct"><strong>Acquisto diretto:</strong> ' +
      escapeHtml(team) + (info.mine ? ' (tu)' : '') +
      ' potrà acquistarlo a <strong>1 credito</strong> dal <strong>' + escapeHtml(when) +
      '</strong>' + (countdown ? ' (' + escapeHtml(countdown) + ')' : '') +
      '. Se arriva un secondo interesse prima dell’acquisto, si va in asta.' +
      (info.limitBlocked
        ? '<div class="purchase-limit-inline"><strong>' +
          escapeHtml(info.mine ? purchaseLimitBlockMessage(info.counts) :
            team + ' ha già occupato tutti i posti acquisti (' + info.counts.completed +
            '/' + info.counts.limit + ' completati, ' + info.counts.reserved +
            ' riservati): acquisto diretto bloccato finché un posto non si libera.') +
          '</strong></div>'
        : '') +
      (info.eligible
        ? '<div class="button-row market-status-actions"><button type="button" class="btn btn-primary" data-action="direct-purchase" data-player-id="' +
          escapeHtml(player.id) + '">Acquista ora — 1 credito</button></div>'
        : info.mine && !compact
          ? '<div class="button-row market-status-actions"><button type="button" class="btn btn-primary" disabled>Acquista ora — 1 credito</button></div>'
          : '') + '</div>';
  }
  if (info.interests.length >= 2) {
    const auction = info.openAuction;
    const preview = autoAuctionPreviewForPlayer(player.id);
    const blocked = autoAuctionBlockedForPlayer(player.id);
    const auctionText = auction
      ? (auction.is_recovery ? 'Recupero programmato: ' : 'Asta programmata: ') +
        '<strong>' + escapeHtml(formatAuctionDateTime(auction.scheduled_at)) + '</strong>.'
      : !autoAuctionsEnabled()
        ? 'programmazione automatica disattivata: il SUPER ADMIN programmerà l’asta manualmente.'
        : preview
          ? 'prevista <strong>' + escapeHtml(formatAuctionDateTime(preview.predicted_at)) +
            '</strong>. <small>Data prevista in base agli interessi attuali; può cambiare se cambiano gli interessi, se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla.</small>'
          : blocked
            ? escapeHtml(autoAuctionBlockedText(blocked))
            : 'data prevista in aggiornamento in base agli interessi attuali.';
    return '<div class="market-status is-auction"><strong>' +
      (auction ? 'Asta:' : 'Asta automatica:') + '</strong> ' +
      auctionText +
      ' Puoi aggiungerti manifestando interesse fino all’avvio.' +
      (!compact ? auctionProposalHtml(player.id, "market") : '') +
      (!isSuperAdmin() && purchaseSlotsFull(myPurchaseCounts())
        ? '<div class="purchase-limit-inline"><strong>' +
          escapeHtml(purchaseLimitBlockMessage(myPurchaseCounts())) + '</strong></div>'
        : '') + '</div>';
  }
  return compact ? '' : '<div class="market-status"><strong>Nessun interesse:</strong> manifesta interesse per entrare nella regola singolo interesse/asta.</div>';
}

function toast(message, type = "info") {
  const box = $("#toasts");
  if (!box) return;
  /* Compatto e non invasivo: niente duplicati, massimo due messaggi,
     scomparsa automatica più rapida per info/successo. */
  Array.from(box.children).forEach((child) => {
    if (child.textContent === message) child.remove();
  });
  while (box.children.length >= 2) box.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = "toast" + (type === "success" ? " is-success" : type === "error" ? " is-error" : "");
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), type === "error" ? 5200 : 3200);
}
function setLoading(on, text = "Caricamento…") {
  const lt = $("#loading-text"); const l = $("#loading");
  if (lt) lt.textContent = text;
  if (l) l.hidden = !on;
}
function friendlyError(error, fallback = "Operazione non riuscita. Riprova.") {
  const msg = (error && (error.message || error.error_description || error.details)) || "";
  if (/invalid login credentials|cannot coerce the result to a single json object|no rows returned|nome società o password non corretti/i.test(msg) ||
      (error && error.code === "PGRST116")) {
    return "Nome società o password non corretti. Controlla il nome esatto della società, maiuscole incluse, e la password personale.";
  }
  if (/duplicate key|unique/i.test(msg)) return "Elemento gia presente: duplicato non consentito.";
  if (/row-level security|permission denied|not authorized/i.test(msg)) return "Non hai i permessi per questa operazione, oppure il mercato e chiuso.";
  if (/failed to fetch|network/i.test(msg)) return "Connessione non riuscita. Controlla la rete e riprova.";
  return msg || fallback;
}

function confirmDialog(title, message, okLabel = "Conferma", options = {}) {
  return new Promise((resolve) => {
    state.confirmResolve = resolve;
    const modal = $("#confirm-modal");
    const card = modal ? modal.querySelector(".modal-card") : null;
    let warning = $("#confirm-warning");
    if (!warning && card) {
      warning = document.createElement("div");
      warning.id = "confirm-warning";
      warning.className = "confirm-warning";
      warning.setAttribute("role", "alert");
      const messageEl = $("#confirm-message");
      if (messageEl && messageEl.parentNode) messageEl.parentNode.insertBefore(warning, messageEl);
    }
    const largeWarning = Boolean(options && options.largeWarning);
    if (card) card.classList.toggle("is-large-warning", largeWarning);
    if (warning) {
      warning.hidden = !largeWarning;
      warning.textContent = largeWarning
        ? (options.warningText || "⚠ ULTIMO POSTO ACQUISTI — LEGGI BENE PRIMA DI CONFERMARE")
        : "";
    }
    $("#confirm-title").textContent = title;
    $("#confirm-message").textContent = message;
    $("#confirm-ok").textContent = okLabel;
    $("#confirm-modal").hidden = false;
    $("#confirm-ok").focus();
  });
}
function closeConfirm(result) {
  const modal = $("#confirm-modal");
  if (modal) {
    modal.hidden = true;
    const card = modal.querySelector(".modal-card");
    if (card) card.classList.remove("is-large-warning");
    const warning = $("#confirm-warning");
    if (warning) { warning.hidden = true; warning.textContent = ""; }
  }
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
  return availablePlayers().map((player) => ({
    player, count: interestsForPlayer(player.id).length, teams: interestedTeamNames(player.id)
  })).sort((a, b) => b.count - a.count || a.player.name.localeCompare(b.player.name, "it"));
}

/* ---------- Rendering ---------- */
function centerActiveNav() {
  const nav = $(".main-nav");
  const active = $(".main-nav .nav-item.is-active");
  if (!nav || !active || window.innerWidth > 900) return;
  const left = active.offsetLeft - Math.max(0, (nav.clientWidth - active.offsetWidth) / 2);
  nav.scrollTo({ left: Math.max(0, left), behavior: "auto" });
}
function renderSystemStatus() {
  const labels = {
    loading: "Connessione…",
    ok: "Online",
    error: "Sistema non disponibile"
  };
  const label = labels[state.systemStatus] || labels.loading;
  const badge = $("#system-status-badge");
  if (badge) {
    badge.className = "system-status-badge is-" + state.systemStatus;
    const text = $("#system-status-text");
    if (text) text.textContent = label;
  }
  const homeAlert = $("#home-system-alert");
  if (homeAlert) homeAlert.hidden = state.systemStatus !== "error";
}
function setSystemStatus(status) {
  state.systemStatus = status;
  renderSystemStatus();
}
function renderPurchaseLimitBanner() {
  const banner = $("#purchase-limit-banner");
  const homeCounter = $("#home-purchase-counter");
  if (!state.profile) return;
  const limit = purchaseLimit();
  if (isSuperAdmin()) {
    if (homeCounter) homeCounter.textContent = "Max " + limit + " per società";
    if (banner) banner.innerHTML = "";
    return;
  }
  const counts = myPurchaseCounts();
  if (homeCounter) homeCounter.textContent = purchaseCountsText(counts);
  if (!banner) return;
  if (purchaseLimitCompleted(counts)) {
    banner.innerHTML = '<div class="purchase-limit-banner is-blocked" role="alert">' +
      '<strong>Acquisti ' + counts.completed + '/' + counts.limit + ' completati.</strong> ' +
      'Non puoi più manifestare interessi, partecipare ad aste o acquistare altri giocatori. ' +
      'Gli interessi residui sono stati rimossi automaticamente. ' +
      '<a href="acquisti.html?v=52">Vedi i tuoi acquisti</a></div>';
  } else if (purchaseSlotsFull(counts)) {
    banner.innerHTML = '<div class="purchase-limit-banner is-warning" role="alert">' +
      '<strong>Ultimo posto acquisti riservato.</strong> ' + escapeHtml(purchaseCountsText(counts)) +
      '. Non puoi acquistare, aggiungerti a nuove aste o fare offerte finché un posto non si libera. ' +
      'Puoi ancora manifestare interessi finché non completi ' + counts.limit + '/' + counts.limit + '. ' +
      '<a href="acquisti.html?v=52">Vedi contatore e riservati</a></div>';
  } else if (counts.remaining === 1) {
    banner.innerHTML = '<div class="purchase-limit-banner is-last-slot">' +
      '<strong>Ti resta un solo posto acquisti.</strong> ' + escapeHtml(purchaseCountsText(counts)) +
      '. Prima di occuparlo riceverai un avviso grande e chiaro. ' +
      '<a href="acquisti.html?v=52">Vedi contatore</a></div>';
  } else {
    banner.innerHTML = "";
  }
}
function renderHeader() {
  if (!state.profile || !$("#current-team")) return;
  $("#current-team").textContent = state.profile.team_name || state.profile.username;
  $("#current-role").textContent = isSuperAdmin() ? "Super Admin" : "Admin squadra";
  renderSystemStatus();
  const navAdmin = $("#nav-admin"); if (navAdmin) navAdmin.hidden = !isSuperAdmin();
  requestAnimationFrame(centerActiveNav);
  const adminState = $("#admin-market-state");
  if (adminState) adminState.textContent = marketOpen() ? "APERTO" : "CHIUSO";
  const openBtn = $("#market-open-button"); if (openBtn) openBtn.disabled = marketOpen();
  const closeBtn = $("#market-close-button"); if (closeBtn) closeBtn.disabled = !marketOpen();
  const autoText = autoAuctionsEnabled()
    ? "Programmazione automatica aste: ATTIVA · giorni senza Serie A 21:00, recupero alla prossima serata consentita se non avviate entro le 23:59."
    : "Programmazione automatica aste: DISATTIVATA · restano possibili programmazioni manuali del SUPER ADMIN.";
  ["#admin-auto-auctions-state", "#auction-auto-status"].forEach((selector) => {
    const el = $(selector); if (el) el.textContent = autoText;
  });
  ["#admin-auto-auctions-toggle", "#auction-auto-toggle"].forEach((selector) => {
    const btn = $(selector);
    if (btn) {
      btn.textContent = autoAuctionsEnabled()
        ? "Disattiva programmazione automatica"
        : "Riattiva programmazione automatica";
      btn.disabled = !isSuperAdmin() || state.auctionBusy;
    }
  });
  const limitInput = $("#admin-purchase-limit");
  if (limitInput && document.activeElement !== limitInput) {
    limitInput.value = purchaseLimit();
  }
  const limitState = $("#admin-purchase-limit-state");
  if (limitState) limitState.textContent =
    "Limite attuale: " + purchaseLimit() + " acquisti completati per società. " +
    "Le modifiche vengono registrate; abbassarlo rimuove interessi residui delle società già al limite.";
  const limitLabel = $("#purchase-limit-label");
  if (limitLabel) limitLabel.textContent = purchaseLimit() + " acquisti";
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
  renderSystemStatus();
  const marketState = $("#stat-market-state");
  if (marketState) {
    marketState.textContent = marketOpen() ? "APERTO" : "CHIUSO";
    marketState.className = "stat-value stat-value-name " +
      (marketOpen() ? "is-market-open" : "is-market-closed");
  }
  $("#stat-players").textContent = availablePlayers().length;
  const greeting = $("#home-greeting");
  if (greeting && state.profile) greeting.textContent =
    "Ciao, " + (state.profile.team_name || state.profile.username);
  const marketNote = $("#stat-market-note");
  if (marketNote) marketNote.textContent = purchasesAreOpen()
    ? "Acquisti e aste aperti"
    : "Interessi aperti · acquisti dal 1 gennaio";
  const myPurchases = $("#stat-my-purchases");
  if (myPurchases) {
    if (isSuperAdmin()) {
      myPurchases.textContent = "Max " + purchaseLimit();
    } else {
      const counts = myPurchaseCounts();
      myPurchases.textContent = counts.completed + "/" + counts.limit;
      const note = $("#stat-purchases-note");
      if (note) note.textContent = counts.reserved
        ? counts.reserved + " posto riservato · " + counts.remaining + " liberi"
        : counts.remaining + " posti liberi";
    }
  }
  $("#stat-my-interests").textContent = state.profile
    ? state.interests.filter((i) => i.admin_id === state.profile.id).length : 0;
  $("#stat-total-interests").textContent = state.interests.length;
  const homeNextAuction = $("#home-next-auction");
  const nextScheduled = state.auctions
    .filter((auction) => ["scheduled","waiting"].includes(auction.status) && !auction.started_at)
    .sort((a, b) => new Date(a.scheduled_at) - new Date(b.scheduled_at))[0];
  const nextPreview = autoAuctionPreviewItems()[0];
  const nextAt = nextScheduled ? nextScheduled.scheduled_at
    : nextPreview ? nextPreview.predicted_at : null;
  const nextName = nextScheduled ? nextScheduled.player_name
    : nextPreview ? nextPreview.player_name : null;
  const statNext = $("#stat-next-auction");
  if (statNext) statNext.textContent = nextAt
    ? new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" }).format(new Date(nextAt))
    : "8 gen";
  const statNextNote = $("#stat-next-auction-note");
  if (statNextNote) statNextNote.textContent = nextAt
    ? nextName + " · " + formatAuctionDateTime(nextAt)
    : "Aste automatiche 8 gennaio, 21:00";
  if (homeNextAuction) {
    homeNextAuction.textContent = nextAt
      ? nextName + " · " + formatAuctionDateTime(nextAt)
      : "Calendario e sala asta";
  }
  const adminSection = $("#home-admin-section");
  if (adminSection) adminSection.hidden = !isSuperAdmin();
  if (isSuperAdmin()) {
    renderActivityInto($("#home-activity-list"), state.activity.slice(0, 10));
  } else {
    const homeActivity = $("#home-activity-list");
    if (homeActivity) homeActivity.innerHTML = "";
  }
}
function filteredPlayers() {
  const q = normalizeKey(state.search);
  let list = availablePlayers().filter((p) => {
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
  const counts = myPurchaseCounts();
  const limitCompleted = !isSuperAdmin() && purchaseLimitCompleted(counts);
  const disabled = !marketOpen() || (!mine && limitCompleted);
  const label = mine ? "RIMUOVI INTERESSE" :
    limitCompleted ? "LIMITE ACQUISTI " + counts.completed + "/" + counts.limit :
    "MANIFESTA INTERESSE";
  const title = !marketOpen() ? "Mercato chiuso: interessi non modificabili" :
    (!mine && limitCompleted ? purchaseLimitBlockMessage(counts) : label);
  return '<button type="button" class="btn btn-primary btn-interest ' + extraClass +
    (mine ? " is-active" : "") + '" data-action="toggle-interest" data-player-id="' +
    escapeHtml(player.id) + '" ' + (disabled ? "disabled" : "") + ' title="' + escapeHtml(title) + '">' +
    label + "</button>";
}
function renderPlayers() {
  if (!$("#players-grid")) return;
  const list = filteredPlayers();
  $("#players-count").textContent = list.length + (list.length === 1 ? " giocatore" : " giocatori") +
    (marketOpen() ? "" : " · Mercato chiuso") +
    (!isSuperAdmin() ? " · " + purchaseCountsText(myPurchaseCounts()) : "");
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
      marketStatusHtml(player) +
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
      '<div class="chip-list">' + chips + '</div>' + marketStatusHtml(r.player, true) + '</div>' +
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
    interestsForPlayer(p.id).length + '</td><td>' +
    (playerIsAvailable(p)
      ? '<span class="status-pill">Disponibile</span>'
      : '<span class="status-pill is-inactive">Acquistato' +
        (p.acquired_team_name ? ' · ' + escapeHtml(p.acquired_team_name) : '') +
        (p.acquisition_price ? ' · ' + escapeHtml(p.acquisition_price) + ' crediti' : '') + '</span>') +
    '</td><td><div class="button-row">' +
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
  renderHeader(); renderPurchaseLimitBanner(); renderDashboard(); renderPlayers(); renderRanking(); renderAdmin();
  renderRosterAdmin(); renderTradeAdmin(); renderTrades(); renderComparator(); renderAnalisiSquadra(); renderAuctions(); renderPurchases();
  const pm = $("#player-modal");
  if (state.modalPlayerId && pm && !pm.hidden) fillPlayerModal(state.modalPlayerId);
}
function showView(name) {
  if (name === "admin" && !isSuperAdmin()) name = "dashboard";
  if (name !== PAGE) { window.location.href = PAGE_FILES[name] || HOME_URL; return; }
  $$(".nav-item").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.view === name));
  requestAnimationFrame(centerActiveNav);
}

/* ---------- Caricamento dati ---------- */
async function loadProfile() {
  const { data, error } = await sb.from("profiles").select("*").eq("id", state.user.id).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Nome società o password non corretti.");
  state.profile = data;
  return data;
}
function clearLoginError() {
  const errorBox = $("#login-error");
  if (!errorBox) return;
  errorBox.textContent = "";
  errorBox.hidden = true;
}
async function loadAll() {
  const loadId = ++state.loadSequence;
  try {
    const activityQuery = isSuperAdmin()
      ? sb.from("activity_logs").select("*").order("created_at", { ascending: false }).limit(100)
      : Promise.resolve({ data: [], error: null });
    const [players, interests, profiles, market, activity] = await Promise.all([
      sb.from("players").select("*").order("name", { ascending: true }),
      sb.from("interests").select("*").order("created_at", { ascending: true }),
      sb.from("profiles").select("*").order("team_name", { ascending: true }),
      sb.from("market_settings").select("*").eq("id", 1).single(),
      activityQuery
    ]);
    if (loadId !== state.loadSequence) return; /* caricamento superato */
    for (const result of [players, interests, profiles, market, activity]) {
      if (result.error) throw result.error;
    }
    state.players = players.data || [];
    state.interests = interests.data || [];
    state.profiles = profiles.data || [];
    state.market = market.data || { is_open: false };
    state.activity = isSuperAdmin() ? (activity.data || []) : [];
    const [rosterPlayers, teamCredits, tradeFactors, tradeAvailability, syncLog, lineupStatus,
      freeAgentStats, auctions, auctionParticipants, auctionPresence, auctionBids, auctionEvents,
      playerMarketStates, directPurchases, purchaseSummary, autoAuctionPreview] = await Promise.all([
      sb.from("roster_players").select("*").order("name", { ascending: true }),
      sb.from("team_credits").select("*"),
      sb.from("roster_player_factors").select("*"),
      sb.from("player_availability").select("*"),
      sb.from("data_sync_log").select("*").order("id", { ascending: false }).limit(1),
      sb.from("lineup_status").select("*"),
      sb.from("free_agent_stats").select("*"),
      sb.from("auctions").select("*").neq("status", "cancelled").order("scheduled_at", { ascending: true }),
      sb.from("auction_participants").select("*").order("team_name", { ascending: true }),
      sb.from("auction_presence").select("*"),
      sb.from("auction_bids").select("*").order("created_at", { ascending: false }).limit(500),
      sb.from("auction_events").select("*").order("created_at", { ascending: false }).limit(500),
      sb.from("player_market_state").select("*"),
      sb.from("direct_purchases").select("*").eq("status", "active")
        .order("purchased_at", { ascending: false }),
      sb.rpc("market_purchase_limit_summary"),
      sb.rpc("market_auto_auction_preview")
    ]);
    if (loadId !== state.loadSequence) return; /* caricamento superato */
    if (tradeFactors.error || tradeAvailability.error) {
      state.tradeFactors = []; state.tradeAvailability = []; state.factorsAvailable = false;
    } else {
      state.tradeFactors = tradeFactors.data || [];
      state.tradeAvailability = tradeAvailability.data || [];
      state.factorsAvailable = state.tradeFactors.length > 0;
    }
    state.lastSync = (!syncLog.error && syncLog.data && syncLog.data[0]) || null;
    /* RLS: un account squadra riceve solo gli stati della propria rosa. */
    state.lineupStatus = lineupStatus.error ? [] : (lineupStatus.data || []);
    state.freeAgentStats = freeAgentStats.error ? [] : (freeAgentStats.data || []);
    state.freeAgentStatsAvailable = !freeAgentStats.error;
    state.playerMarketStates = playerMarketStates.error ? [] : (playerMarketStates.data || []);
    state.directPurchases = directPurchases.error ? [] : (directPurchases.data || []);
    state.marketAutomationAvailable = !playerMarketStates.error && !directPurchases.error;
    state.purchaseSummary = purchaseSummary.error ? null : purchaseSummary.data;
    state.purchaseLimitAvailable = !purchaseSummary.error;
    state.autoAuctionPreview = autoAuctionPreview.error ? null : autoAuctionPreview.data;
    state.autoAuctionPreviewAvailable = !autoAuctionPreview.error;
    if (rosterPlayers.error || teamCredits.error) {
      /* Tabelle rose non ancora create: il portale resta funzionante e il
         valutatore mostra lo stato vuoto. */
      state.rosterPlayers = [];
      state.teamCredits = [];
      state.rostersAvailable = false;
    } else {
      state.rosterPlayers = rosterPlayers.data || [];
      state.teamCredits = teamCredits.data || [];
      state.rostersAvailable = true;
    }
    if (auctions.error || auctionParticipants.error) {
      state.auctions = []; state.auctionParticipants = []; state.auctionPresence = [];
      state.auctionBids = []; state.auctionEvents = []; state.auctionsAvailable = false;
    } else {
      const previouslySelectedAuctionId = state.selectedAuctionId;
      const previouslySelectedWasVisible = Boolean(previouslySelectedAuctionId &&
        state.auctions.some((a) => a.id === previouslySelectedAuctionId && a.status !== "cancelled"));
      /* Difesa in profondità: RLS e query escludono già le annullate; lo
         stato frontend non deve mai conservarle o mostrarle in alcuna lista,
         sala, card o conteggio, nemmeno per il SUPER ADMIN. */
      state.auctions = (auctions.data || []).filter((a) => a.status !== "cancelled");
      const visibleAuctionIds = new Set(state.auctions.map((a) => a.id));
      const onlyVisibleAuction = (row) => visibleAuctionIds.has(row.auction_id);
      state.auctionParticipants = (auctionParticipants.data || []).filter(onlyVisibleAuction);
      state.auctionPresence = auctionPresence.error ? [] : (auctionPresence.data || []).filter(onlyVisibleAuction);
      state.auctionBids = auctionBids.error ? [] : (auctionBids.data || []).filter(onlyVisibleAuction);
      state.auctionEvents = auctionEvents.error ? [] : (auctionEvents.data || []).filter(onlyVisibleAuction);
      state.auctionsAvailable = true;
      if (previouslySelectedAuctionId && !visibleAuctionIds.has(previouslySelectedAuctionId)) {
        state.selectedAuctionId = null;
        if (PAGE === "auctions") {
          const url = new URL(window.location.href);
          if (url.searchParams.has("asta")) {
            url.searchParams.delete("asta");
            window.history.replaceState({}, "", url);
          }
          if (previouslySelectedWasVisible) {
            toast("L’asta è stata annullata dal SUPER ADMIN.", "info");
          }
        }
      }
      if (!state.selectedAuctionId) {
        const priority = { live: 0, paused: 1, waiting: 2, awaiting_validation: 3, scheduled: 4 };
        const first = state.auctions.filter((a) => priority[a.status] !== undefined)
          .sort((a, b) => priority[a.status] - priority[b.status] ||
            new Date(a.scheduled_at) - new Date(b.scheduled_at))[0];
        if (first) state.selectedAuctionId = first.id;
      }
    }
    const secondaryOk = !rosterPlayers.error && !teamCredits.error &&
      !tradeFactors.error && !tradeAvailability.error && !lineupStatus.error && !freeAgentStats.error &&
      !auctions.error && !auctionParticipants.error &&
      !playerMarketStates.error && !directPurchases.error;
    setSystemStatus(secondaryOk ? "ok" : "error");
    renderAll();
  } catch (error) {
    if (loadId === state.loadSequence) {
      setSystemStatus("error");
      renderDashboard();
    }
    throw error;
  }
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
  const tables = ["interests", "players", "market_settings", "profiles"];
  if (isSuperAdmin()) tables.push("activity_logs");
  if (state.rostersAvailable) tables.push("roster_players", "team_credits");
  if (state.factorsAvailable) tables.push("roster_player_factors", "player_availability");
  if (state.freeAgentStatsAvailable) tables.push("free_agent_stats");
  if (state.marketAutomationAvailable) tables.push("player_market_state", "direct_purchases");
  if (state.auctionsAvailable) {
    tables.push("auctions", "auction_participants");
    if (PAGE === "auctions") tables.push("auction_presence", "auction_bids", "auction_events");
  }
  tables.forEach((table) => {
    channel = channel.on("postgres_changes",
      { event: "*", schema: "public", table }, scheduleReload);
  });
  state.realtimeChannel = channel.subscribe((status) => {
    if (status === "SUBSCRIBED") {
      badge.textContent = "Realtime: attivo";
      if (state.systemStatus !== "error") setSystemStatus("ok");
    } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
      badge.textContent = "Realtime: errore, riconnessione…";
      setSystemStatus("error");
      renderDashboard();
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
  if (PAGE === "login") { window.location.replace(HOME_URL); return; }
  if (PAGE === "admin" && !isSuperAdmin()) { window.location.replace(HOME_URL); return; }
  const appView = $("#app-view"); if (appView) appView.hidden = false;
  await loadAll();
  subscribeRealtime();
  showView(PAGE);
  if (PAGE === "notifications") initNotificationsPage();
  syncPushSubscriptionIfGranted();
  maybeShowNotificationPrompt();
  if (PAGE === "auctions") startAuctionLoops();
  if (PAGE === "purchases") {
    if (state.purchaseClockTimer) clearInterval(state.purchaseClockTimer);
    state.purchaseClockTimer = setInterval(renderPurchases, 30000);
  }
}
async function handleLogin(event) {
  event.preventDefault();
  const username = $("#login-username").value.trim();
  const password = $("#login-password").value; // esatta, maiuscole incluse
  const errorBox = $("#login-error");
  clearLoginError();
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
    /* Se Auth ha accettato un account senza profilo portale, chiudi subito
       quella sessione: non deve restare attiva né produrre errori tecnici. */
    if (state.user) { try { await sb.auth.signOut(); } catch (_) {} }
    state.user = null; state.profile = null;
    errorBox.textContent = friendlyError(error, "Nome società o password non corretti.");
    errorBox.hidden = false;
  } finally { setLoading(false); }
}
async function handleLogout() {
  setLoading(true, "Uscita…");
  stopAuctionLoops();
  if (state.purchaseClockTimer) clearInterval(state.purchaseClockTimer);
  state.purchaseClockTimer = null;
  try {
    if (state.realtimeChannel) await sb.removeChannel(state.realtimeChannel);
    await sb.auth.signOut();
  } catch (error) { console.warn(error); }
  state.user = null; state.profile = null; state.realtimeChannel = null;
  setLoading(false);
  window.location.replace("index.html?v=52");
}

/* ---------- Interessi e dettaglio ---------- */
async function toggleInterest(playerId, button) {
  if (!marketOpen()) { toast("Mercato chiuso: gli interessi non sono modificabili.", "error"); return; }
  if (!myInterest(playerId) && !isSuperAdmin() &&
      purchaseLimitCompleted(myPurchaseCounts())) {
    toast(purchaseLimitBlockMessage(myPurchaseCounts()), "error");
    renderAll();
    return;
  }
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
    scheduleReload();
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
  let modalMarket = $("#modal-market-status");
  if (!modalMarket) {
    modalMarket = document.createElement("div");
    modalMarket.id = "modal-market-status";
    const teamsEl = $("#modal-player-teams");
    if (teamsEl && teamsEl.parentNode) teamsEl.parentNode.insertBefore(modalMarket, teamsEl.nextSibling);
  }
  if (modalMarket) modalMarket.innerHTML = marketStatusHtml(player);
  const btn = $("#modal-interest-button");
  const mine = Boolean(myInterest(player.id));
  const counts = myPurchaseCounts();
  const limitCompleted = !isSuperAdmin() && purchaseLimitCompleted(counts);
  btn.textContent = mine ? "RIMUOVI INTERESSE" :
    limitCompleted ? "LIMITE ACQUISTI " + counts.completed + "/" + counts.limit + " COMPLETATO" :
    "MANIFESTA INTERESSE";
  btn.classList.toggle("is-active", mine);
  btn.disabled = !marketOpen() || (!mine && limitCompleted);
  btn.title = !marketOpen() ? "Mercato chiuso" :
    (!mine && limitCompleted ? purchaseLimitBlockMessage(counts) : btn.textContent);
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

function buildAuctionsImageData(source) {
  const data = source || {};
  const players = Array.isArray(data.players) ? data.players : state.players;
  const interests = Array.isArray(data.interests) ? data.interests : state.interests;
  const profiles = Array.isArray(data.profiles) ? data.profiles : state.profiles;
  const auctions = Array.isArray(data.auctions) ? data.auctions : state.auctions;
  const participants = Array.isArray(data.auctionParticipants)
    ? data.auctionParticipants : state.auctionParticipants;
  const previewSource = data.autoAuctionPreview !== undefined
    ? data.autoAuctionPreview : state.autoAuctionPreview;
  const previewItems = Array.isArray(previewSource)
    ? previewSource
    : (previewSource && Array.isArray(previewSource.items) ? previewSource.items : []);
  const playerById = new Map(players.map((player) => [player.id, player]));
  const teamById = new Map(profiles.map((profile) => [profile.id, profile]));
  const interestedTeams = (playerId) => interests
    .filter((interest) => interest.player_id === playerId)
    .map((interest) => teamById.get(interest.admin_id))
    .filter(Boolean)
    .map((profile) => profile.team_name || profile.username || "Squadra")
    .sort((a, b) => a.localeCompare(b, "it"));
  const participantTeams = (auction) => {
    const rows = participants
      .filter((row) => row.auction_id === auction.id && row.status !== "removed")
      .sort((a, b) => String(a.team_name).localeCompare(String(b.team_name), "it"));
    if (!rows.length) return interestedTeams(auction.player_id);
    return rows.map((row) => row.team_name +
      (row.status === "left" ? " (ha lasciato)" :
        row.status === "excluded" ? " (esclusa)" : ""));
  };
  const statusFor = (auction) => {
    if (auction.status === "live") return "In corso";
    if (auction.status === "paused") return auction.pause_reason === "disconnect"
      ? "In corso · sospesa per disconnessione" : "In corso · sospesa dal SUPER ADMIN";
    if (auction.status === "waiting") return auction.is_recovery
      ? "Recupero · in attesa delle società coinvolte"
      : "In attesa delle società coinvolte";
    if (auction.status === "awaiting_validation") return "Conclusa · in attesa di validazione";
    if (auction.is_recovery) return "Recupero programmato";
    if (auction.scheduling_mode === "proposed") return "Programmata · data proposta da una società";
    if (auction.scheduling_mode === "automatic") return "Programmata automaticamente";
    if (auction.scheduling_mode === "manual") return "Programmata dal SUPER ADMIN";
    return "Programmata";
  };
  const visibleStatuses = ["scheduled", "waiting", "live", "paused", "awaiting_validation"];
  const actual = auctions
    .filter((auction) => auction && visibleStatuses.includes(auction.status))
    .map((auction) => {
      const player = playerById.get(auction.player_id) || {};
      return {
        id: auction.id,
        kind: "actual",
        playerId: auction.player_id,
        playerName: auction.player_name || player.name || "Giocatore",
        role: auction.player_role || player.role || "C",
        club: auction.player_team || player.team || "Club non indicato",
        quotation: auction.player_quotation ?? player.quotation,
        scheduledAt: auction.scheduled_at,
        status: statusFor(auction),
        teams: participantTeams(auction),
        proposer: ["proposed", "manual"].includes(auction.scheduling_mode)
          ? (auction.schedule_proposed_by_team_name || "") : ""
      };
    });
  const actualPlayerIds = new Set(actual.map((auction) => auction.playerId));
  const predicted = previewItems
    .filter((item) => item && item.player_id && !actualPlayerIds.has(item.player_id))
    .map((item) => {
      const player = playerById.get(item.player_id) || {};
      const teams = Array.isArray(item.teams) && item.teams.length
        ? item.teams.slice().sort((a, b) => String(a).localeCompare(String(b), "it"))
        : interestedTeams(item.player_id);
      return {
        id: "preview-" + item.player_id,
        kind: "predicted",
        playerId: item.player_id,
        playerName: item.player_name || player.name || "Giocatore",
        role: item.player_role || player.role || "C",
        club: item.player_team || player.team || "Club non indicato",
        quotation: item.player_quotation ?? player.quotation,
        scheduledAt: item.predicted_at,
        status: "Prevista automatica",
        teams,
        proposer: ""
      };
    });
  const items = actual.concat(predicted)
    .filter((auction) => auction.scheduledAt && !Number.isNaN(new Date(auction.scheduledAt).getTime()))
    .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt) ||
      String(a.playerName).localeCompare(String(b.playerName), "it"));
  return {
    generatedAt: data.generatedAt ? new Date(data.generatedAt) : new Date(),
    items,
    total: items.length,
    predicted: items.filter((auction) => auction.kind === "predicted").length,
    scheduled: items.filter((auction) => auction.kind === "actual" &&
      /Programmata|Recupero programmato/.test(auction.status)).length,
    liveOrWaiting: items.filter((auction) => /In corso|In attesa|validazione/.test(auction.status)).length,
    next: items[0] || null
  };
}

function prepareAuctionImageCards(auctions, S, wrapText, fs) {
  const BODY = 'Arial, Helvetica, sans-serif';
  for (const auction of auctions) {
    const quotation = auction.quotation === null || auction.quotation === undefined || auction.quotation === ""
      ? "" : "  •  Quotazione " + formatQuotation(auction.quotation);
    auction._dateLines = wrapText(formatAuctionDateTime(auction.scheduledAt), 800,
      "700 " + fs(29) + "px " + BODY);
    auction._playerLines = wrapText(auction.playerName, 800, "700 " + fs(34) + "px " + BODY);
    auction._metaLines = wrapText(
      (ROLE_NAMES[auction.role] || auction.role) + "  •  " + auction.club + quotation +
      "  •  " + auction.status,
      800, "600 " + fs(25) + "px " + BODY);
    auction._teamLines = wrapText(
      (auction.kind === "predicted" ? "Società interessate: " : "Partecipanti: ") +
        (auction.teams.length ? auction.teams.join("  •  ") : "da confermare"),
      800, "400 " + fs(26) + "px " + BODY);
    auction._proposerLines = auction.proposer
      ? wrapText("Data proposta/spostata da " + auction.proposer, 800,
          "italic 400 " + fs(24) + "px " + BODY)
      : [];
    auction._imageHeight = Math.ceil((48 +
      auction._dateLines.length * 35 + 4 +
      auction._playerLines.length * 40 + 4 +
      auction._metaLines.length * 31 + 6 +
      auction._teamLines.length * 33 +
      (auction._proposerLines.length ? 6 + auction._proposerLines.length * 30 : 0)) * S);
  }
  return auctions;
}
function auctionImageCardsHeight(auctions, S) {
  return auctions.length
    ? auctions.reduce((sum, auction) => sum + auction._imageHeight + Math.ceil(12 * S), 0)
    : Math.ceil((92 + 12) * S);
}
function drawAuctionImageCards(ctx, auctions, M, y, CW, S, fs, roundedRect, drawLines) {
  const INK = "#04193a", LINE = "#d8e1ef", MUTED = "#5d6f8d";
  const DISPLAY = '"Arial Narrow", Arial, sans-serif';
  const BODY = 'Arial, Helvetica, sans-serif';
  if (!auctions.length) {
    roundedRect(M, y, CW, 92 * S, 16);
    ctx.fillStyle = "#ffffff"; ctx.fill();
    ctx.strokeStyle = LINE; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = MUTED;
    ctx.font = "italic 400 " + fs(27) + "px " + BODY;
    ctx.textAlign = "left";
    ctx.fillText("Nessuna asta programmata o prevista al momento.", M + 32, y + 30 * S);
    return y + (92 + 12) * S;
  }
  for (const auction of auctions) {
    const colors = ROLE_COLORS[auction.role] || ROLE_COLORS.C;
    roundedRect(M, y, CW, auction._imageHeight, 16);
    ctx.fillStyle = "#ffffff"; ctx.fill();
    ctx.strokeStyle = LINE; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = colors.main;
    ctx.fillRect(M + 2, y + 14 * S, 10, auction._imageHeight - 28 * S);
    ctx.beginPath();
    ctx.arc(M + 58, y + 48 * S, 27 * S, 0, Math.PI * 2);
    ctx.fillStyle = colors.main; ctx.fill();
    ctx.fillStyle = colors.text;
    ctx.font = "700 " + fs(29) + "px " + DISPLAY;
    ctx.textAlign = "center";
    ctx.fillText(auction.role || "?", M + 58, y + 33 * S);
    ctx.textAlign = "left";
    let textY = y + 24 * S;
    ctx.fillStyle = "#9a6a00";
    ctx.font = "700 " + fs(29) + "px " + BODY;
    textY = drawLines(auction._dateLines, M + 104, textY, 35 * S) + 4 * S;
    ctx.fillStyle = INK;
    ctx.font = "700 " + fs(34) + "px " + BODY;
    textY = drawLines(auction._playerLines, M + 104, textY, 40 * S) + 4 * S;
    ctx.fillStyle = MUTED;
    ctx.font = "600 " + fs(25) + "px " + BODY;
    textY = drawLines(auction._metaLines, M + 104, textY, 31 * S) + 6 * S;
    ctx.fillStyle = "#24365a";
    ctx.font = "400 " + fs(26) + "px " + BODY;
    textY = drawLines(auction._teamLines, M + 104, textY, 33 * S);
    if (auction._proposerLines.length) {
      ctx.fillStyle = MUTED;
      ctx.font = "italic 400 " + fs(24) + "px " + BODY;
      drawLines(auction._proposerLines, M + 104, textY + 6 * S, 30 * S);
    }
    y += auction._imageHeight + 12 * S;
  }
  return y;
}


function buildInterestsImageData(source) {
  const data = source || {};
  const players = (Array.isArray(data.players) ? data.players : state.players)
    .filter((player) => player && player.market_status !== "acquired");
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
    teamGroups,
    auctions: buildAuctionsImageData(data)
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
  const density = report.followedPlayers + report.totalInterests * 0.6 + report.auctions.total * 2.4;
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

  prepareAuctionImageCards(report.auctions.items, S, wrapText, fs);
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
    "non è un acquisto, non è un’assegnazione e non comporta alcun impegno d’asta. " +
    "Le date previste possono cambiare se cambiano gli interessi o se una società propone un’altra data in un giorno senza Serie A. " +
    "Gli acquisti completati sono nella sezione Acquisti.";
  const footerLines = wrapText(footerText, CW - 64, "400 " + fs(26) + "px " + BODY);
  const footerHeight = Math.ceil((64 + footerLines.length * 34) * S);

  const headerHeight = 262;
  const statsHeight = 126;
  const sectionTitleHeight = Math.round(68 * S);
  const totalHeight = Math.ceil(
    headerHeight + 26 + statsHeight + 38 +
    sectionTitleHeight + Math.ceil(22 * S) +
    auctionImageCardsHeight(report.auctions.items, S) + Math.ceil(26 * S) +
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
  ctx.fillText("PORTALE INTERATTIVO FANTA CASTRONUOVO  •  2026/2027", M, 38);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 64px " + DISPLAY;
  ctx.fillText("MERCATO SVINCOLATI", M, 72);
  ctx.font = "700 42px " + DISPLAY;
  ctx.fillStyle = SKY;
  ctx.fillText("RIEPILOGO INTERESSI E ASTE", M, 142);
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

  // Aste programmate e previste, in ordine cronologico.
  y = sectionTitle("ASTE PROGRAMMATE E PREVISTE", y,
    report.auctions.total + (report.auctions.total === 1 ? " asta" : " aste"));
  y = drawAuctionImageCards(ctx, report.auctions.items, M, y, CW, S, fs, roundedRect, drawLines);
  y += 14 * S;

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

function imageFilename(prefix, date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date || new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return prefix + "-" + value.year + "-" + value.month + "-" + value.day + ".png";
}
function interestsImageFilename(date) {
  return imageFilename("fanta-castronuovo-interessi", date);
}
function auctionsImageFilename(date) {
  return imageFilename("fanta-castronuovo-aste", date);
}

function createAuctionsImageCanvas(source, scaleOverride) {
  const report = buildAuctionsImageData(source);
  const W = 1080, M = 56, CW = W - M * 2;
  const INK = "#04193a", INK2 = "#0a2a5c", SKY = "#8fc0ff", GOLD = "#c9a24a";
  const PAPER = "#f3f6fb", LINE = "#d8e1ef", MUTED = "#5d6f8d";
  const DISPLAY = '"Arial Narrow", Arial, sans-serif';
  const BODY = 'Arial, Helvetica, sans-serif';
  const S = scaleOverride || (report.total <= 8 ? 1 : report.total <= 16 ? 0.86 :
    report.total <= 28 ? 0.7 : report.total <= 45 ? 0.56 : 0.45);
  const fs = (size) => Math.max(10, Math.round(size * S));
  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  function wrapText(text, maxWidth, font) {
    mctx.font = font;
    const words = String(text ?? "").split(/\s+/).filter(Boolean);
    if (!words.length) return [""];
    const lines = []; let line = "";
    const pushLongWord = (word) => {
      let chunk = "";
      for (const ch of word) {
        if (chunk && mctx.measureText(chunk + ch).width > maxWidth) {
          lines.push(chunk); chunk = ch;
        } else chunk += ch;
      }
      return chunk;
    };
    for (const word of words) {
      const candidate = line ? line + " " + word : word;
      if (mctx.measureText(candidate).width <= maxWidth) line = candidate;
      else {
        if (line) lines.push(line);
        line = mctx.measureText(word).width > maxWidth ? pushLongWord(word) : word;
      }
    }
    if (line) lines.push(line);
    return lines;
  }
  prepareAuctionImageCards(report.items, S, wrapText, fs);
  const footerText = "Le date previste possono cambiare se cambiano gli interessi, " +
    "se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla. " +
    "Gli acquisti completati sono nella sezione Acquisti.";
  const footerLines = wrapText(footerText, CW - 64, "400 " + fs(26) + "px " + BODY);
  const footerHeight = Math.ceil((64 + footerLines.length * 34) * S);
  const headerHeight = 262, statsHeight = 126;
  const sectionTitleHeight = Math.round(68 * S);
  const totalHeight = Math.ceil(headerHeight + 26 + statsHeight + 38 +
    sectionTitleHeight + Math.ceil(22 * S) +
    auctionImageCardsHeight(report.items, S) +
    Math.ceil(24 * S) + footerHeight + 52);
  if (totalHeight > 14500 && S > 0.34) {
    return createAuctionsImageCanvas(source, Math.max(0.34, S * 14500 / totalHeight * 0.98));
  }
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = totalHeight;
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
  ctx.fillStyle = PAPER; ctx.fillRect(0, 0, W, totalHeight);
  const gradient = ctx.createLinearGradient(0, 0, W, headerHeight);
  gradient.addColorStop(0, INK); gradient.addColorStop(1, INK2);
  ctx.fillStyle = gradient; ctx.fillRect(0, 0, W, headerHeight);
  ctx.fillStyle = "#009246"; ctx.fillRect(0, 0, W / 3, 8);
  ctx.fillStyle = "#ffffff"; ctx.fillRect(W / 3, 0, W / 3, 8);
  ctx.fillStyle = "#ce2b37"; ctx.fillRect((W / 3) * 2, 0, W / 3, 8);
  ctx.fillStyle = GOLD; ctx.fillRect(0, headerHeight - 6, W, 6);
  ctx.textAlign = "left";
  ctx.fillStyle = GOLD; ctx.font = "700 24px " + BODY;
  ctx.fillText("PORTALE INTERATTIVO FANTA CASTRONUOVO  •  2026/2027", M, 38);
  ctx.fillStyle = "#ffffff"; ctx.font = "700 64px " + DISPLAY;
  ctx.fillText("MERCATO SVINCOLATI", M, 72);
  ctx.font = "700 42px " + DISPLAY; ctx.fillStyle = SKY;
  ctx.fillText("ASTE PROGRAMMATE E PREVISTE", M, 142);
  const generatedLabel = new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome", day: "2-digit", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  }).format(report.generatedAt);
  ctx.font = "400 25px " + BODY; ctx.fillStyle = "#dbeafe";
  ctx.fillText("Generato il " + generatedLabel, M, 202);

  let y = headerHeight + 26;
  ctx.save();
  ctx.shadowColor = "rgba(4,25,58,.14)"; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8;
  roundedRect(M, y, CW, statsHeight, 18);
  ctx.fillStyle = "#ffffff"; ctx.fill(); ctx.restore();
  const stats = [
    { value: String(report.total), label: "ASTE TOTALI" },
    { value: String(report.predicted), label: "PREVISTE" },
    { value: String(report.scheduled), label: "PROGRAMMATE" },
    { value: String(report.liveOrWaiting), label: "IN CORSO / ATTESA" }
  ];
  stats.forEach((stat, index) => {
    const colW = CW / 4, x = M + colW * index;
    if (index > 0) {
      ctx.strokeStyle = LINE; ctx.lineWidth = 2; ctx.beginPath();
      ctx.moveTo(x, y + 22); ctx.lineTo(x, y + statsHeight - 22); ctx.stroke();
    }
    ctx.textAlign = "center"; ctx.fillStyle = INK;
    ctx.font = "700 48px " + DISPLAY;
    ctx.fillText(stat.value, x + colW / 2, y + 20);
    ctx.fillStyle = MUTED; ctx.font = "700 19px " + BODY;
    ctx.fillText(stat.label, x + colW / 2, y + 82);
  });
  ctx.textAlign = "left";
  y += statsHeight + 38;
  roundedRect(M, y, CW, sectionTitleHeight, 16);
  ctx.fillStyle = INK; ctx.fill();
  ctx.fillStyle = GOLD;
  ctx.fillRect(M + 18, y + 14 * S, 8, sectionTitleHeight - 28 * S);
  ctx.fillStyle = "#ffffff"; ctx.font = "700 " + fs(36) + "px " + DISPLAY;
  ctx.fillText("CALENDARIO ASTE", M + 42, y + 15 * S);
  ctx.font = "600 " + fs(23) + "px " + BODY; ctx.fillStyle = SKY;
  ctx.textAlign = "right";
  ctx.fillText("ordine cronologico", M + CW - 28, y + 21 * S);
  ctx.textAlign = "left";
  y += sectionTitleHeight + 22 * S;
  y = drawAuctionImageCards(ctx, report.items, M, y, CW, S, fs, roundedRect, drawLines);
  y += 12 * S;
  roundedRect(M, y, CW, footerHeight, 18);
  ctx.fillStyle = INK; ctx.fill();
  ctx.fillStyle = GOLD; ctx.font = "700 " + fs(24) + "px " + BODY;
  ctx.fillText("NOTA", M + 32, y + 22 * S);
  ctx.fillStyle = "#ffffff"; ctx.font = "400 " + fs(26) + "px " + BODY;
  drawLines(footerLines, M + 32, y + 56 * S, 34 * S);
  return canvas;
}

async function downloadPortalImage(kind) {
  if (state.downloadingImage) return;
  if (!sb) { toast("Supabase non è configurato: impossibile generare l’immagine.", "error"); return; }
  state.downloadingImage = true;
  const buttons = $$(".btn-download-image, .btn-download-auctions-image");
  const originalLabels = buttons.map((btn) => btn.textContent);
  buttons.forEach((btn) => {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Generazione immagine…";
  });
  try {
    await loadAll();
    const isAuctions = kind === "auctions";
    const canvas = isAuctions ? createAuctionsImageCanvas() : createInterestsImageCanvas();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Generazione PNG non riuscita.");
    const url = URL.createObjectURL(blob);
    const filename = isAuctions ? auctionsImageFilename(new Date()) : interestsImageFilename(new Date());
    const link = document.createElement("a");
    if ("download" in link) {
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toast((isAuctions ? "Immagine aste generata: " : "Immagine interessi generata: ") + filename, "success");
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
async function downloadInterestsImage() { return downloadPortalImage("interests"); }
async function downloadAuctionsImage() { return downloadPortalImage("auctions"); }
window.FantaInterestsImage = {
  createCanvas: createInterestsImageCanvas,
  buildData: buildInterestsImageData,
  download: downloadInterestsImage
};
window.FantaAuctionsImage = {
  createCanvas: createAuctionsImageCanvas,
  buildData: buildAuctionsImageData,
  download: downloadAuctionsImage
};


/* ---------- Modello interno rose/fattori (stato titolarità e Comparatore) ---------- */
function tradeTeams() {
  return state.profiles
    .filter((p) => p.role === "admin" && p.active)
    .slice()
    .sort((a, b) => String(a.team_name).localeCompare(String(b.team_name), "it"));
}
function rosterForTeam(profileId) {
  const order = { P: 0, D: 1, C: 2, A: 3 };
  return state.rosterPlayers
    .filter((p) => p.profile_id === profileId)
    .slice()
    .sort((a, b) => (order[a.role] - order[b.role]) ||
      String(a.name).localeCompare(String(b.name), "it"));
}
function creditRowFor(profileId) {
  return state.teamCredits.find((c) => c.profile_id === profileId) || null;
}
function residualCreditsFor(profileId) {
  const row = creditRowFor(profileId);
  if (!row) return null;
  if (row.current_credits !== null && row.current_credits !== undefined) {
    return Number(row.current_credits) + Number(row.january_bonus ?? 100);
  }
  return Number(row.credits);
}
function formatTradeValue(value) {
  const n = Number(value);
  return Number.isFinite(n)
    ? n.toLocaleString("it-IT", { minimumFractionDigits: 0, maximumFractionDigits: 2 })
    : "—";
}
function formatShare(value) {
  return Number(value).toLocaleString("it-IT", {
    minimumFractionDigits: 1, maximumFractionDigits: 1
  }) + "%";
}


/* ---------- Valutatore v2: fattori rest-of-season ---------- */
function tradePlayerKey(name) {
  return String(name || "").replace(/ø/gi, "o").replace(/ð/gi, "d").replace(/ı/g, "i")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function factorForPlayer(player) {
  const key = tradePlayerKey(player.name);
  return state.tradeFactors.find((f) => f.player_key === key) || null;
}
function availabilityForPlayer(player) {
  const key = tradePlayerKey(player.name);
  return state.tradeAvailability.find((a) => a.player_key === key) || null;
}
const TRADE_REMAINING_ROUNDS = 23;
function estimateForPlayer(player) {
  const factor = factorForPlayer(player);
  const availability = availabilityForPlayer(player);
  const model = window.FantaTradeModel;
  if (!model) return { matched: false, value: Math.round(Number(player.quotation || 0)), warnings: [] };
  const est = model.estimatePlayerValue({
    cost: Number(player.quotation || 0), role: player.role,
    factor, availability, remainingRounds: TRADE_REMAINING_ROUNDS
  });
  est.factor = factor; est.availability = availability;
  return est;
}
function statusBadgeText(availability) {
  if (!availability) return "";
  if (availability.status === "out") return "OUT";
  if (availability.status === "dubbio") return "IN DUBBIO";
  if (availability.status === "squalificato") return "SQUALIFICATO";
  if (availability.risk_level === "alto") return "RISCHIO INFORTUNI ALTO";
  return "";
}
function riskLabel(level) {
  return { basso: "Basso", moderato: "Moderato", alto: "Alto",
    dati_insufficienti: "Dati insufficienti" }[level] || "Dati insufficienti";
}
function pctText(mult) {
  const pct = Math.round((Number(mult || 1) - 1) * 1000) / 10;
  return (pct > 0 ? "+" : "") + String(pct).replace(".", ",") + "%";
}
function playerBreakdownHtml(player) {
  const est = player.estimate || estimateForPlayer(player);
  const f = est.factor; const av = est.availability;
  if (!est.matched || !f) {
    return '<article class="trade-player-card"><h4>' + escapeHtml(player.name) +
      ' <span class="status-badge is-unknown">dati attuali non abbinati</span></h4>' +
      '<p>Valore = costo acquisto: <strong>' + formatTradeValue(player.quotation) +
      '</strong> crediti. Nessun fattore inventato.</p></article>';
  }
  const badge = statusBadgeText(av);
  const stats = player.role === "P"
    ? f.mp + " presenze, " + f.starts + " da titolare, " + f.minutes + " minuti, " +
      f.clean_sheets + " clean sheet, " + f.saves + " parate, " + f.goals_against + " gol subiti"
    : f.mp + " presenze, " + f.starts + " da titolare, " + f.minutes + " minuti, " +
      f.goals + " gol, " + f.assists + " assist, " + f.yellow + " gialli" +
      (f.red ? ", " + f.red + " rossi" : "");
  const fantasyStats = (f.fantamedia !== null && f.fantamedia !== undefined) ||
      (f.media_voto !== null && f.media_voto !== undefined)
    ? "<li>Rendimento reale caricato dal Super Admin: " +
      (f.fantamedia !== null && f.fantamedia !== undefined
        ? "fantamedia " + escapeHtml(String(f.fantamedia).replace(".", ",")) : "") +
      (f.media_voto !== null && f.media_voto !== undefined
        ? (f.fantamedia !== null && f.fantamedia !== undefined ? " · " : "") +
          "media voto " + escapeHtml(String(f.media_voto).replace(".", ",")) : "") +
      (f.partite_voto ? " · partite a voto " + escapeHtml(f.partite_voto) : "") +
      (f.fantamedia_source_name ? " · fonte: " + escapeHtml(f.fantamedia_source_name) : "") +
      "</li>"
    : "";
  const injury = av
    ? '<p class="trade-injury"><strong>Disponibilità:</strong> ' +
      escapeHtml(av.status === "ok" ? "disponibile" : av.status) +
      (av.note ? " — " + escapeHtml(av.note) : "") +
      (av.return_label ? " · rientro stimato: " + escapeHtml(av.return_label) : "") +
      '<br><strong>Rischio infortuni stimato: ' + escapeHtml(riskLabel(av.risk_level)) + '</strong>' +
      (av.risk_note ? " — " + escapeHtml(av.risk_note) : "") +
      (av.source_name ? '<br><small>Fonte disponibilità/rischio: ' + escapeHtml(av.source_name) + "</small>" : "") + "</p>"
    : '<p class="trade-injury"><strong>Rischio infortuni stimato: Dati insufficienti</strong> — storico infortuni non disponibile.</p>';
  return '<article class="trade-player-card"><h4>' + escapeHtml(player.name) +
    ' <span class="role-badge role-badge-small role-' + escapeHtml(player.role) + '">' + escapeHtml(player.role) + "</span> " +
    escapeHtml(f.club) +
    (badge ? ' <span class="status-badge is-' + escapeHtml(av.status) + '">' + escapeHtml(badge) + "</span>" : "") +
    '</h4><p class="trade-player-value">Valore stimato fino a fine stagione: <strong>' +
    formatTradeValue(est.value) + '</strong> crediti (fascia prudente ' +
    formatTradeValue(est.rangeLow) + "–" + formatTradeValue(est.rangeHigh) + ")</p>" +
    "<ul class=\"trade-breakdown\">" +
    "<li>Base costo acquisto (non quotazione attuale): " + formatTradeValue(player.quotation) + " (peso 45%)</li>" +
    "<li>Rendimento stagionale stimato: " + formatTradeValue(Math.round(est.perfValue)) +
    " crediti (peso 55%) — dati osservati finora: " + escapeHtml(stats) + "</li>" +
    fantasyStats +
    "<li>Valore stagionale stimato: " + formatTradeValue(Math.round(est.seasonValue)) + " crediti</li>" +
    "<li>Effetto stimato disponibilità/rientro: " + pctText(est.availabilityMultiplier) +
    " · effetto stimato rischio infortuni: " + pctText(est.riskMultiplier) + "</li>" +
    "<li>Effetto stimato calendario residuo: " + pctText(est.restCalendarMultiplier) +
    " · aggiustamento stimato breve termine (prossime 5): " + pctText(est.nextCalendarMultiplier) + "</li>" +
    (f.next_fixtures ? "<li>Prossime avversarie: " + escapeHtml(f.next_fixtures) + "</li>" : "") +
    "</ul>" + injury +
    '<p class="muted"><small>Dati osservati: statistiche Kaggle e calendario openfootball CC0' +
    (f.source_name ? " (" + escapeHtml(f.source_name) + ")" : "") +
    ". Minuti attesi, titolarità futura, rendimento e valore sono stime derivate nel portale; nessun dato Fantacalcio.it è importato automaticamente.</small></p></article>";
}

/* Calcolo puro, testabile: valore giocatore = quotazione nelle rose,
   crediti 1 a 1. Nessun coefficiente nascosto. */
function tradePlayerValue(player) {
  const v = Number(player.estimatedValue);
  return Number.isFinite(v) ? v : Number(player.quotation || 0);
}
function evaluateTrade(input) {
  const aPlayers = input.aPlayers || [];
  const bPlayers = input.bPlayers || [];
  const aCredits = Number(input.aCredits || 0);
  const bCredits = Number(input.bCredits || 0);
  const aName = input.aName || "Squadra A";
  const bName = input.bName || "Squadra B";
  const errors = [];
  [["A", aName, aPlayers, aCredits], ["B", bName, bPlayers, bCredits]]
    .forEach(([side, name, players, credits]) => {
      if (!Number.isFinite(credits) || credits < 0 || !Number.isInteger(credits)) {
        errors.push("Crediti per " + name + ": inserisci un numero intero maggiore o uguale a 0.");
      }
      const seen = new Set();
      players.forEach((player) => {
        if (seen.has(player.id)) {
          errors.push(player.name + " è selezionato più volte per " + name + ".");
        }
        seen.add(player.id);
        if (!Number.isFinite(Number(player.quotation)) || Number(player.quotation) < 0) {
          errors.push("Quotazione non valida per " + player.name + ".");
        }
      });
      const total = players.reduce((sum, p) => sum + tradePlayerValue(p), 0) +
        (Number.isFinite(credits) ? credits : 0);
      if (!players.length && !(credits > 0)) {
        errors.push(name + " deve ricevere almeno un giocatore o dei crediti.");
      } else if (!(total > 0)) {
        errors.push("Il valore ricevuto da " + name + " deve essere maggiore di 0.");
      }
      void side;
    });
  const aPlayersValue = aPlayers.reduce((sum, p) => sum + tradePlayerValue(p), 0);
  const bPlayersValue = bPlayers.reduce((sum, p) => sum + tradePlayerValue(p), 0);
  const aTotal = aPlayersValue + (Number.isFinite(aCredits) ? aCredits : 0);
  const bTotal = bPlayersValue + (Number.isFinite(bCredits) ? bCredits : 0);
  const grandTotal = aTotal + bTotal;
  const aShare = grandTotal > 0 ? (aTotal / grandTotal) * 100 : 50;
  const bShare = grandTotal > 0 ? (bTotal / grandTotal) * 100 : 50;
  const difference = Math.abs(aTotal - bTotal);
  const differencePoints = Math.abs(aShare - bShare);
  const favoured = aTotal === bTotal ? null : (aTotal > bTotal ? "A" : "B");
  const favouredName = favoured === "A" ? aName : favoured === "B" ? bName : null;
  let category = "balanced";
  let verdict = "Scambio equilibrato";
  if (differencePoints > 15) {
    category = "unbalanced";
    verdict = "Sbilanciato a favore di " + favouredName;
  } else if (differencePoints > 5) {
    category = "slight";
    verdict = "Leggermente vantaggioso per " + favouredName;
  }
  const conguaglio = Math.round(difference);
  return {
    errors, aPlayersValue, bPlayersValue, aCredits, bCredits,
    aTotal, bTotal, grandTotal, aShare, bShare,
    difference, differencePoints, favoured, favouredName,
    category, verdict,
    conguaglio,
    conguaglioTo: conguaglio > 0 && favoured ? (favoured === "A" ? "B" : "A") : null
  };
}

function tradeTeamIds() {
  const a = $("#trade-team-a");
  const b = $("#trade-team-b");
  return { aId: a ? a.value : "", bId: b ? b.value : "" };
}
function tradeTeamName(profileId, fallback) {
  const profile = profileById(profileId);
  return profile ? (profile.team_name || profile.username) : fallback;
}
function tradeSourceTeamId(side) {
  const { aId, bId } = tradeTeamIds();
  /* A riceve giocatori dalla rosa di B; B riceve dalla rosa di A. */
  return side === "a" ? bId : aId;
}
function optionSuffix(p) {
  const est = estimateForPlayer(p);
  const club = (est.factor && est.factor.club) || p.club || "";
  const badge = statusBadgeText(est.availability)
    .replace("IN DUBBIO", "DUBBIO")
    .replace("SQUALIFICATO", "SQUALIF.")
    .replace("RISCHIO INFORTUNI ALTO", "RISCHIO ALTO");
  /* Label corta per select mobile: "Pulisic (Milan) · 37".
     Il significato del numero resta spiegato da titolo/dettagli. */
  return (club ? "(" + club + ") · " : "· ") + formatTradeValue(est.value) +
    (badge ? " · " + badge : "") + (!est.matched ? " · ?" : "");
}
function tradeRowOptionsHtml(side, selectedId) {
  const roster = rosterForTeam(tradeSourceTeamId(side));
  const groups = ROLE_ORDER.map((role) => {
    const players = roster.filter((p) => p.role === role);
    if (!players.length) return "";
    return '<optgroup label="' + escapeHtml(ROLE_PLURALS[role]) + '">' +
      players.map((p) =>
        '<option value="' + escapeHtml(p.id) + '" title="' +
        escapeHtml(p.name + " — valore stagionale stimato") + '"' +
        (p.id === selectedId ? " selected" : "") + ">" +
        escapeHtml(p.name) + " " + escapeHtml(optionSuffix(p)) + "</option>"
      ).join("") + "</optgroup>";
  }).join("");
  return '<option value="">Seleziona un giocatore…</option>' + groups;
}
function addTradeRow(side, selectedId) {
  const container = $("#trade-rows-" + side);
  if (!container) return null;
  const row = document.createElement("div");
  row.className = "trade-row";
  row.innerHTML =
    '<div class="trade-row-main">' +
      '<select class="trade-player-select" data-trade-side="' + side +
        '" aria-label="Giocatore ricevuto">' +
        tradeRowOptionsHtml(side, selectedId || "") +
      "</select>" +
      '<button class="btn btn-secondary btn-small trade-remove" type="button" ' +
        'aria-label="Rimuovi giocatore">Rimuovi</button>' +
    "</div>" +
    '<p class="trade-row-detail muted"></p>';
  container.appendChild(row);
  const select = row.querySelector(".trade-player-select");
  select.addEventListener("change", () => updateTradeResult());
  row.querySelector(".trade-remove").addEventListener("click", () => {
    row.remove();
    if (!container.querySelector(".trade-row")) addTradeRow(side);
    updateTradeResult();
  });
  return row;
}
function resetTradeSelections() {
  ["a", "b"].forEach((side) => {
    const container = $("#trade-rows-" + side);
    if (container) container.innerHTML = "";
    addTradeRow(side);
    const credits = $("#trade-credits-" + side);
    if (credits) credits.value = "0";
  });
  updateTradeResult();
}
function resetTradeAll() {
  const teams = tradeTeams().filter((team) => rosterForTeam(team.id).length > 0);
  const selectA = $("#trade-team-a");
  const selectB = $("#trade-team-b");
  if (isSuperAdmin() && teams.length >= 2) {
    fillTradeTeamSelect(selectA, teams, teams[0].id, false);
    selectA.value = teams[0].id;
    const opponents = teams.filter((team) => team.id !== selectA.value);
    fillTradeTeamSelect(selectB, opponents, opponents[0].id, false);
    selectB.value = opponents[0].id;
  } else if (selectA && selectB) {
    const opponents = teams.filter((team) => team.id !== selectA.value);
    if (opponents.length) {
      fillTradeTeamSelect(selectB, opponents, opponents[0].id, false);
      selectB.value = opponents[0].id;
    }
  }
  const details = $("#trade-details");
  if (details) details.open = false;
  resetTradeSelections();
  toast("Valutatore azzerato.");
}
function tradeCandidateInputs(teamId) {
  return rosterForTeam(teamId).map((player) => ({
    id: player.id, name: player.name, role: player.role,
    cost: Number(player.quotation || 0),
    factor: factorForPlayer(player), availability: availabilityForPlayer(player)
  }));
}
function renderTradeCandidates(teamId, teamName) {
  const box = $("#trade-candidates");
  const note = $("#trade-candidates-note");
  if (!box || !window.FantaTradeModel) return;
  if (note) note.textContent = isSuperAdmin()
    ? "Vista gestione: solo rosa di " + teamName + ". Chi finora non ha reso rispetto a quanto è costato."
    : "Privato: solo la tua rosa. Chi finora non ha reso rispetto a quanto è costato.";
  const candidates = window.FantaTradeModel.tradeCandidates(
    tradeCandidateInputs(teamId), TRADE_REMAINING_ROUNDS);
  if (!candidates.length) {
    box.innerHTML = '<p class="muted">Nessun candidato evidente: la rosa sta rendendo in linea con i costi.</p>';
    return;
  }
  box.innerHTML = candidates.map((c) => {
    const player = state.rosterPlayers.find((pl) => pl.profile_id === teamId && pl.name === c.name);
    const badge = c.status === "out" ? "OUT" : c.status === "dubbio" ? "IN DUBBIO" :
      c.status === "squalificato" ? "SQUALIFICATO" :
      c.riskLevel === "alto" ? "RISCHIO INFORTUNI ALTO" : "";
    return '<article class="trade-candidate">' +
      '<div class="trade-candidate-main"><div><strong>' + escapeHtml(c.name) + '</strong> ' +
      '<span class="role-badge role-badge-small role-' + escapeHtml(c.role) + '">' + escapeHtml(c.role) + '</span> ' +
      '<span class="candidate-label">' + escapeHtml(c.label) + '</span>' +
      (badge ? ' <span class="status-badge is-' + escapeHtml(c.status) + '">' + escapeHtml(badge) + '</span>' : '') +
      '<p>' + escapeHtml(c.reason) + '</p>' +
      '<small>Costo acquisto ' + formatTradeValue(c.cost) + ' · valore stimato ' + formatTradeValue(c.value) +
      ' · ' + c.minutesPerMatch + ' min/partita osservati · titolare finora ' + c.startPct + '%</small></div>' +
      '<button class="btn btn-secondary btn-small" type="button" data-trade-candidate="' +
      escapeHtml(player ? player.id : "") + '">Valuta scambio</button></div></article>';
  }).join("");
}
function prefillTradeCandidate(playerId) {
  const player = state.rosterPlayers.find((pl) => pl.id === playerId);
  if (!player) return;
  const container = $("#trade-rows-b");
  if (!container) return;
  container.innerHTML = "";
  addTradeRow("b", player.id);
  const creditsA = $("#trade-credits-a");
  const creditsB = $("#trade-credits-b");
  if (creditsA) creditsA.value = "0";
  if (creditsB) creditsB.value = "0";
  updateTradeResult();
  toast(player.name + " inserito in «Tu dai».");
  const grid = $(".trade-grid");
  if (grid) grid.scrollIntoView({ behavior: "smooth", block: "start" });
}
function collectTradeSide(side) {
  const sourceId = tradeSourceTeamId(side);
  const players = [];
  const errors = [];
  $$("#trade-rows-" + side + " .trade-player-select").forEach((select) => {
    if (!select.value) return;
    const player = state.rosterPlayers.find((p) => p.id === select.value);
    if (!player || player.profile_id !== sourceId) {
      errors.push("Selezione non coerente con le rose scelte: ricontrolla i giocatori.");
      return;
    }
    const est = estimateForPlayer(player);
    players.push(Object.assign({}, player, { estimatedValue: est.value, estimate: est }));
  });
  const creditsInput = $("#trade-credits-" + side);
  const rawCredits = creditsInput ? String(creditsInput.value).trim() : "0";
  const credits = rawCredits === "" ? 0 : Number(rawCredits.replace(",", "."));
  return { players, credits, errors };
}
function currentTradeEvaluation() {
  const { aId, bId } = tradeTeamIds();
  const aName = tradeTeamName(aId, "Squadra A");
  const bName = tradeTeamName(bId, "Squadra B");
  const sideA = collectTradeSide("a");
  const sideB = collectTradeSide("b");
  const result = evaluateTrade({
    aPlayers: sideA.players, bPlayers: sideB.players,
    aCredits: sideA.credits, bCredits: sideB.credits,
    aName, bName
  });
  result.errors = sideA.errors.concat(sideB.errors, result.errors);
  result.aId = aId; result.bId = bId;
  result.aName = aName; result.bName = bName;
  result.aPlayers = sideA.players; result.bPlayers = sideB.players;
  if (aId && bId && aId === bId) {
    result.errors.unshift("Scegli due squadre diverse.");
  }
  return result;
}
function updateTradeRowDetails() {
  ["a", "b"].forEach((side) => {
    const selects = $$("#trade-rows-" + side + " .trade-player-select");
    const chosen = selects.map((s) => s.value).filter(Boolean);
    selects.forEach((select) => {
      Array.from(select.options).forEach((option) => {
        option.disabled = Boolean(option.value && option.value !== select.value &&
          chosen.includes(option.value));
      });
      const detail = select.closest(".trade-row").querySelector(".trade-row-detail");
      const player = state.rosterPlayers.find((p) => p.id === select.value);
      if (player) {
        const est = estimateForPlayer(player);
        const badge = statusBadgeText(est.availability);
        detail.innerHTML = '<span class="role-badge role-badge-small role-' +
          escapeHtml(player.role) + '">' + escapeHtml(player.role) + "</span> " +
          escapeHtml((est.factor && est.factor.club) || player.club || ROLE_NAMES[player.role] || player.role) +
          " · <strong>valore stimato " + escapeHtml(formatTradeValue(est.value)) + "</strong>" +
          (badge ? ' <span class="status-badge is-' + escapeHtml(est.availability.status) + '">' + escapeHtml(badge) + "</span>" : "");
      } else {
        detail.textContent = side === "a" ? "Scegli chi ricevi." : "Scegli chi dai.";
      }
    });
  });
}
function renderTradeCreditsList() {
  const box = $("#trade-credits-list");
  if (!box) return;
  box.innerHTML = tradeTeams().map((team) => {
    const row = creditRowFor(team.id);
    const available = residualCreditsFor(team.id);
    const detail = row && row.current_credits !== null && row.current_credits !== undefined
      ? "Attuali " + formatTradeValue(row.current_credits) + " + " +
        formatTradeValue(row.january_bonus ?? 100) + " gennaio"
      : "Crediti non ancora caricati";
    return '<div class="trade-credit-row"><div><strong>' +
      escapeHtml(team.team_name) + '</strong><small>' + escapeHtml(detail) +
      '</small></div><span class="trade-credit-available">' +
      (available === null ? "—" : escapeHtml(formatTradeValue(available))) +
      "</span></div>";
  }).join("");
}
function renderTradeResidual(side, result, adjustment) {
  const el = $("#trade-residual-" + side);
  if (!el) return;
  const profileId = side === "a" ? result.aId : result.bId;
  const teamName = side === "a" ? result.aName : result.bName;
  const available = residualCreditsFor(profileId);
  el.hidden = false;
  if (available === null || !Number.isFinite(available)) {
    el.className = "trade-residual";
    el.textContent = "Crediti disponibili di " + teamName +
      " non ancora caricati (attuali + 100 di gennaio): il conguaglio resta teorico.";
    return;
  }
  const row = creditRowFor(profileId);
  let after = side === "a"
    ? available - result.bCredits + result.aCredits
    : available - result.aCredits + result.bCredits;
  if (adjustment && adjustment.known && result.conguaglioTo) {
    const payerSide = result.conguaglioTo === "A" ? "b" : "a";
    if (side === payerSide) after -= adjustment.payable;
    else after += adjustment.payable;
  }
  el.className = "trade-residual" + (after < 0 ? " is-warning" : "");
  el.textContent = "Crediti disponibili " + teamName + ": " +
    formatTradeValue(available) +
    (row && row.current_credits !== null && row.current_credits !== undefined
      ? " (attuali " + formatTradeValue(row.current_credits) + " + " +
        formatTradeValue(row.january_bonus ?? 100) + " gennaio)"
      : "") +
    " · residuo dopo lo scambio: " + formatTradeValue(after) +
    (after < 0 ? " — non fattibile con i crediti disponibili." : ".");
}
function conguaglioAdjustment(result) {
  const model = window.FantaTradeModel;
  if (!result.conguaglio || !result.conguaglioTo || !model) return null;
  const payerId = result.conguaglioTo === "A" ? result.bId : result.aId;
  const alreadyGives = result.conguaglioTo === "A" ? result.aCredits : result.bCredits;
  const alreadyReceives = result.conguaglioTo === "A" ? result.bCredits : result.aCredits;
  return model.creditAdjustment({ theoretical: result.conguaglio,
    available: residualCreditsFor(payerId), alreadyGives, alreadyReceives });
}
function tradeDataUpdatedAt() {
  const dates = state.tradeFactors.map((f) => f.updated_at).filter(Boolean).sort();
  return dates.length ? dates[dates.length - 1] : null;
}
function renderTradeDataInfo() {
  const el = $("#trade-data-info");
  const updated = tradeDataUpdatedAt();
  const detailsDate = $("#trade-data-updated");
  if (detailsDate) detailsDate.textContent = updated
    ? "Dati fattori caricati."
    : "Dati fattori non ancora caricati.";
  if (!el) return;
  if (!state.factorsAvailable) {
    el.hidden = false;
    el.className = "alert alert-warning";
    el.textContent = "Dati attuali non ancora caricati: per ora conta solo il costo d'acquisto.";
    return;
  }
  const ageDays = updated ? (Date.now() - new Date(updated).getTime()) / 86400000 : 999;
  if (ageDays > 10) {
    el.hidden = false;
    el.className = "alert alert-warning";
    el.textContent = "Attenzione: i dati potrebbero non essere recenti. Chiedi al Super Admin di aggiornarli.";
  } else {
    el.hidden = true;
    el.textContent = "";
  }
}
function simpleTradeVerdict(result) {
  if (result.errors.length) return "Scegli i giocatori";
  if (result.category === "balanced") return "Equilibrato";
  const forMe = result.favoured === "A";
  if (result.category === "unbalanced") {
    return isSuperAdmin()
      ? "Sbilanciato a favore di " + result.favouredName
      : forMe ? "Sbilanciato a favore tuo" : "Sbilanciato a favore dell'altra squadra";
  }
  return isSuperAdmin()
    ? "Conviene a " + result.favouredName
    : forMe ? "Conviene a te" : "Conviene all'altra squadra";
}
function tradeReasons(result) {
  const reasons = [];
  const players = result.aPlayers.concat(result.bPlayers);
  const add = (text) => { if (text && reasons.length < 3 && !reasons.includes(text)) reasons.push(text); };
  players.forEach((player) => {
    const est = player.estimate || estimateForPlayer(player);
    const av = est.availability;
    if (av && av.status === "out") add(player.name + " è fuori: pesa sul valore fino a fine stagione.");
    else if (av && av.status === "dubbio") add(player.name + " è in dubbio: disponibilità incerta.");
    else if (av && av.risk_level === "alto") add(player.name + ": rischio infortuni stimato alto.");
  });
  players.forEach((player) => {
    const est = player.estimate || estimateForPlayer(player);
    if (!est.matched) add(player.name + ": dati attuali non abbinati, conta il costo pagato.");
    else if (Number(est.playing || 0) >= 0.72) add(player.name + ": titolarità stimata e minuti attesi solidi.");
    else if (Number(est.playing || 0) < 0.38) add(player.name + ": pochi minuti osservati, titolarità futura incerta.");
  });
  players.forEach((player) => {
    const est = player.estimate || estimateForPlayer(player);
    const cost = Number(player.quotation || 0);
    if (cost >= 15 && est.value >= cost * 1.15) add(player.name + " sta rendendo sopra il costo pagato.");
    else if (cost >= 15 && est.value <= cost * 0.7) add(player.name + " finora ha reso sotto il costo pagato.");
    else if (Math.min(est.restCalendarMultiplier || 1, est.nextCalendarMultiplier || 1) < 0.965) {
      add(player.name + ": calendario sfavorevole.");
    } else if (Math.max(est.restCalendarMultiplier || 1, est.nextCalendarMultiplier || 1) > 1.035) {
      add(player.name + ": calendario favorevole.");
    }
  });
  if (!reasons.length && !result.errors.length) {
    add("Valori stimati vicini: decide soprattutto l'esigenza di rosa.");
  }
  return reasons.slice(0, 3);
}
function updateTradeResult() {
  if (!$("#trade-app") || $("#trade-app").hidden) return;
  const { aId, bId } = tradeTeamIds();
  const aName = tradeTeamName(aId, "Squadra A");
  const bName = tradeTeamName(bId, "Squadra B");
  $$("[data-trade-name-a]").forEach((el) => { el.textContent = aName; });
  $$("[data-trade-name-b]").forEach((el) => { el.textContent = bName; });
  if (isSuperAdmin()) {
    $("#trade-side-a-title").textContent = aName + " riceve";
    $("#trade-side-b-title").textContent = aName + " dà";
    $("#trade-side-a-source").textContent = "Dalla rosa di " + bName + ".";
    $("#trade-side-b-source").textContent = "Dalla rosa di " + aName + ".";
    $("#trade-credits-a-label").textContent = "Crediti che riceve " + aName;
    $("#trade-credits-b-label").textContent = "Crediti che dà " + aName;
    $("#trade-credits-a-hint").textContent = "Aggiunti da " + bName + " a favore di " + aName + ".";
    $("#trade-credits-b-hint").textContent = "Aggiunti da " + aName + " a favore di " + bName + ".";
  } else {
    $("#trade-side-a-title").textContent = "Tu ricevi";
    $("#trade-side-b-title").textContent = "Tu dai";
    $("#trade-side-a-source").textContent = "Dalla rosa di " + bName + ".";
    $("#trade-side-b-source").textContent = "Dalla tua rosa (" + aName + ").";
    $("#trade-credits-a-label").textContent = "Crediti che ricevi";
    $("#trade-credits-b-label").textContent = "Crediti che dai";
    $("#trade-credits-a-hint").textContent = "Aggiunti da " + bName + " a tuo favore.";
    $("#trade-credits-b-hint").textContent = "Aggiunti da te a favore di " + bName + ".";
  }
  renderTradeCandidates(aId, aName);
  updateTradeRowDetails();

  const result = currentTradeEvaluation();
  state.lastTradeResult = result;
  $("#trade-total-a").textContent = formatTradeValue(result.aTotal);
  $("#trade-total-b").textContent = formatTradeValue(result.bTotal);
  $("#trade-value-a").textContent = formatTradeValue(result.aTotal);
  $("#trade-value-b").textContent = formatTradeValue(result.bTotal);
  $("#trade-share-a").textContent = formatShare(result.aShare);
  $("#trade-share-b").textContent = formatShare(result.bShare);
  $("#trade-balance-a").style.width = result.aShare + "%";
  $("#trade-balance-b").style.width = result.bShare + "%";
  const adjustment = conguaglioAdjustment(result);
  renderTradeCreditsList();
  renderTradeResidual("a", result, adjustment);
  renderTradeResidual("b", result, adjustment);

  const breakdown = $("#trade-breakdown");
  if (breakdown) {
    const cards = result.aPlayers.concat(result.bPlayers);
    breakdown.innerHTML = cards.length
      ? "<h3>Scomposizione giocatori</h3>" + cards.map(playerBreakdownHtml).join("")
      : "";
  }
  renderTradeDataInfo();
  const errorBox = $("#trade-error");
  const pill = $("#trade-verdict-pill");
  const verdict = $("#trade-verdict");
  const conguaglio = $("#trade-conguaglio");
  const reasonsBox = $("#trade-reasons");
  if (result.errors.length) {
    errorBox.hidden = true;
    pill.textContent = "Scegli i giocatori";
    pill.className = "trade-verdict-pill is-pending";
    verdict.textContent = "Scegli almeno un giocatore che dai e uno che ricevi, oppure dei crediti.";
    conguaglio.textContent = "";
    if (reasonsBox) reasonsBox.innerHTML = "";
    return;
  }
  errorBox.hidden = true;
  const simpleVerdict = simpleTradeVerdict(result);
  pill.textContent = simpleVerdict;
  pill.className = "trade-verdict-pill is-" + result.category;
  verdict.textContent = simpleVerdict + ".";
  if (result.conguaglio > 0 && result.conguaglioTo) {
    const payerName = result.conguaglioTo === "A" ? bName : aName;
    const receiverName = result.conguaglioTo === "A" ? aName : bName;
    if (adjustment && adjustment.known && !adjustment.feasible) {
      conguaglio.textContent = "Conguaglio massimo pagabile: " + adjustment.payable +
        " crediti da " + payerName + " a " + receiverName +
        ". Con i crediti disponibili non si pareggia del tutto: resta sbilanciato di " +
        adjustment.shortfall + " crediti.";
    } else if (adjustment && adjustment.known) {
      conguaglio.textContent = isSuperAdmin()
        ? "Conguaglio consigliato: " + payerName + " aggiunge " + adjustment.payable +
          " crediti a " + receiverName + " (pagabile)."
        : result.conguaglioTo === "A"
          ? "Conguaglio consigliato: " + bName + " ti aggiunge " + adjustment.payable + " crediti (pagabile)."
          : "Conguaglio consigliato: aggiungi " + adjustment.payable + " crediti a " + bName + " (pagabile).";
    } else {
      conguaglio.textContent = "Conguaglio teorico: " + result.conguaglio +
        " crediti da " + payerName + " a " + receiverName +
        ". Crediti disponibili non ancora caricati (attuali + 100 di gennaio): pagabilità da verificare.";
    }
  } else {
    conguaglio.textContent = "Nessun conguaglio necessario.";
  }
  if (reasonsBox) {
    reasonsBox.innerHTML = tradeReasons(result)
      .map((reason) => "<li>" + escapeHtml(reason) + "</li>").join("");
  }
}
function tradeSummaryText(result) {
  const linesFor = (players, credits) => {
    const lines = players.map((p) => {
      const est = p.estimate || estimateForPlayer(p);
      const badge = statusBadgeText(est.availability);
      return "• " + p.name + " (" + p.role +
        ((est.factor && est.factor.club) ? " · " + est.factor.club : "") +
        ") — valore stimato " + formatTradeValue(est.value) +
        " (costo " + formatTradeValue(p.quotation) + ")" +
        (badge ? " ⚠️ " + badge : "") +
        (est.availability && est.availability.risk_level === "alto"
          ? " · rischio infortuni ALTO" : "");
    });
    if (credits > 0) lines.push("• Crediti — " + formatTradeValue(credits));
    return lines.length ? lines : ["• —"];
  };
  const updated = tradeDataUpdatedAt();
  return [
    "⚖️ VALUTATORE SCAMBI — PORTALE INTERATTIVO FANTA CASTRONUOVO",
    "Stima orientata al valore fino a fine stagione",
    "",
    result.aName + " riceve:",
    ...linesFor(result.aPlayers, result.aCredits),
    "Totale ricevuto: " + formatTradeValue(result.aTotal) +
      " (" + formatShare(result.aShare) + ")",
    "",
    result.bName + " riceve:",
    ...linesFor(result.bPlayers, result.bCredits),
    "Totale ricevuto: " + formatTradeValue(result.bTotal) +
      " (" + formatShare(result.bShare) + ")",
    "",
    "Verdetto: " + simpleTradeVerdict(result) + ".",
    (() => {
      const adj = conguaglioAdjustment(result);
      if (!result.conguaglio || !result.conguaglioTo) return "Nessun conguaglio necessario.";
      const payer = result.conguaglioTo === "A" ? result.bName : result.aName;
      const receiver = result.conguaglioTo === "A" ? result.aName : result.bName;
      if (adj && adj.known && !adj.feasible) {
        return "Conguaglio massimo pagabile: " + adj.payable + " crediti da " + payer +
          " a " + receiver + "; resta sbilanciato di " + adj.shortfall + " crediti.";
      }
      if (adj && adj.known) return "Conguaglio consigliato pagabile: " + payer +
        " aggiunge " + adj.payable + " crediti a " + receiver + ".";
      return "Conguaglio teorico: " + result.conguaglio + " crediti da " + payer +
        " a " + receiver + " (crediti disponibili da caricare: attuali + 100 gennaio).";
    })(),
    "",
    "Valutazione orientativa e non vincolante: costo acquisto, rendimento stagionale stimato, minuti attesi, disponibilita'/rischio infortuni stimato e calendario residuo. Forma breve e prossime partite pesano poco."
  ].join("\n");
}
async function copyTradeSummary() {
  const result = currentTradeEvaluation();
  if (result.errors.length) {
    updateTradeResult();
    toast("Completa prima lo scambio: " + result.errors[0], "error");
    return;
  }
  const text = tradeSummaryText(result);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      area.remove();
    }
    toast("Riepilogo scambio copiato: incollalo nel gruppo.", "success");
  } catch (_) {
    toast("Copia non riuscita in questo browser: seleziona il risultato e copialo manualmente.", "error");
  }
}
function fillTradeTeamSelect(select, teams, selectedId, disabled) {
  if (!select) return;
  select.innerHTML = teams.map((team) =>
    '<option value="' + escapeHtml(team.id) + '">' +
    escapeHtml(team.team_name || team.username) + "</option>").join("");
  /* Selezione sempre esplicita: mai affidarsi al primo option scelto
     implicitamente dal browser o a un valore ripristinato non valido. */
  select.value = teams.some((team) => team.id === selectedId)
    ? selectedId : (teams[0] ? teams[0].id : "");
  select.disabled = Boolean(disabled);
}
function renderTrades(options = {}) {
  const app = $("#trade-app");
  const empty = $("#trade-empty");
  if (!app || !empty || !state.profile) return;
  const teams = tradeTeams();
  const teamsWithRoster = teams.filter((team) => rosterForTeam(team.id).length > 0);
  const ownTeam = teams.find((team) => team.id === state.profile.id) || null;
  let emptyReason = "";
  if (!state.rostersAvailable || !state.rosterPlayers.length) {
    emptyReason = "Il valutatore usa solo i giocatori presenti nelle rose ufficiali delle squadre. " +
      "Appena il Super Admin carica il file CSV delle rose, qui potrai selezionare i giocatori " +
      "della tua squadra e quelli dell'avversario.";
  } else if (!isSuperAdmin() && (!ownTeam || !rosterForTeam(ownTeam.id).length)) {
    emptyReason = "La rosa della tua squadra non è ancora stata caricata: il valutatore sarà " +
      "disponibile appena il Super Admin importa il CSV completo delle rose.";
  } else if (teamsWithRoster.length < 2) {
    emptyReason = "Per valutare uno scambio servono le rose di almeno due squadre: " +
      "al momento non sono ancora state caricate tutte.";
  }
  if (emptyReason) {
    app.hidden = true;
    empty.hidden = false;
    $("#trade-empty-text").textContent = emptyReason;
    $("#trade-empty-admin").hidden = !isSuperAdmin();
    return;
  }

  const selectA = $("#trade-team-a");
  const selectB = $("#trade-team-b");
  const previousA = selectA.value;
  const previousB = selectB.value;
  /* Prima si decidono entrambe le squadre in modo deterministico, poi
     si costruiscono le liste giocatori. L'app viene mostrata solo alla
     fine: al primo render non esistono liste momentaneamente incoerenti. */
  const desiredA = isSuperAdmin()
    ? (teamsWithRoster.some((team) => team.id === options.teamA) ? options.teamA
      : teamsWithRoster.some((team) => team.id === previousA) ? previousA
      : teamsWithRoster[0].id)
    : ownTeam.id;
  const opponents = teamsWithRoster.filter((team) => team.id !== desiredA);
  const desiredB = opponents.some((team) => team.id === options.teamB) ? options.teamB
    : opponents.some((team) => team.id === previousB) ? previousB
    : opponents[0].id;

  if (isSuperAdmin()) {
    fillTradeTeamSelect(selectA, teamsWithRoster, desiredA, false);
    $("#trade-team-a-hint").textContent =
      "Come Super Admin puoi scegliere entrambe le squadre per test e gestione.";
  } else {
    fillTradeTeamSelect(selectA, [ownTeam], desiredA, true);
    $("#trade-team-a-hint").textContent =
      "Lato bloccato sulla squadra con cui hai effettuato l'accesso.";
  }
  fillTradeTeamSelect(selectB, opponents, desiredB, false);

  if (!state.tradeInitialized || options.resetSelections) {
    state.tradeInitialized = true;
    const wasHidden = app.hidden;
    app.hidden = true;
    resetTradeSelections(); /* updateTradeResult è no-op finché è nascosta */
    app.hidden = wasHidden;
  } else {
    /* Aggiornamento dati/realtime: conserva le selezioni ancora coerenti,
       azzera quelle che non appartengono più alla rosa sorgente. */
    ["a", "b"].forEach((side) => {
      const container = $("#trade-rows-" + side);
      if (!container || !container.querySelector(".trade-row")) {
        if (container) container.innerHTML = "";
        addTradeRow(side);
        return;
      }
      $$("#trade-rows-" + side + " .trade-player-select").forEach((select) => {
        const selected = select.value;
        const player = state.rosterPlayers.find((p) => p.id === selected);
        const valid = player && player.profile_id === tradeSourceTeamId(side);
        select.innerHTML = tradeRowOptionsHtml(side, valid ? selected : "");
        select.value = valid ? selected : "";
      });
    });
  }
  empty.hidden = true;
  app.hidden = false;
  updateTradeResult();
}
function handleTradeTeamChange() {
  /* Un solo render sincrono con le squadre appena scelte e selezioni
     azzerate: niente liste vecchie, reload o toast correttivo. */
  renderTrades({
    teamA: $("#trade-team-a").value,
    teamB: $("#trade-team-b").value,
    resetSelections: true
  });
}


/* ---------- Comparatore nativo: rosa + svincolati ---------- */
function comparatorNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function comparatorFormat(value, decimals = 2) {
  const n = comparatorNumber(value);
  return n === null ? "—" : n.toLocaleString("it-IT", {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals
  });
}
function comparatorPrivateCategory(rosterPlayer) {
  /* Privacy stato titolarità: categoria solo per la propria rosa o SUPER ADMIN.
     Per le rose altrui non viene calcolata né mostrata e non entra nel verdetto. */
  if (!rosterPlayer || !state.profile) return null;
  if (!isSuperAdmin() && rosterPlayer.profile_id !== state.profile.id) return null;
  const model = window.FantaTradeModel;
  if (!model || !model.playerSchierabilita) return null;
  const scored = model.playerSchierabilita({
    name: rosterPlayer.name, role: rosterPlayer.role,
    factor: factorForPlayer(rosterPlayer),
    availability: availabilityForPlayer(rosterPlayer),
    override: lineupOverrideFor(rosterPlayer),
    playedRounds: lineupPlayedRounds(), dataUpdatedAt: tradeDataUpdatedAt()
  });
  return scored ? scored : null;
}
function comparatorEntries() {
  const statsByPlayer = new Map(state.freeAgentStats.map((row) => [row.player_id, row]));
  const roster = state.rosterPlayers.map((player) => {
    const factor = factorForPlayer(player);
    const availability = availabilityForPlayer(player);
    const estimate = estimateForPlayer(player);
    const privateCategory = comparatorPrivateCategory(player);
    return {
      key: "roster:" + player.id, kind: "roster", id: player.id,
      name: player.name, role: player.role,
      club: (factor && factor.club) || player.club || "—",
      owner: teamNameById(player.profile_id), ownerId: player.profile_id,
      statusLabel: "In rosa · " + teamNameById(player.profile_id),
      purchaseCost: comparatorNumber(player.quotation), quotation: null,
      interests: null, interestedTeams: [],
      pv: factor ? comparatorNumber(factor.partite_voto) : null,
      mediaVoto: factor ? comparatorNumber(factor.media_voto) : null,
      fantamedia: factor ? comparatorNumber(factor.fantamedia) : null,
      appearances: factor ? comparatorNumber(factor.mp) : null,
      starts: factor ? comparatorNumber(factor.starts) : null,
      minutes: factor ? comparatorNumber(factor.minutes) : null,
      goals: factor ? comparatorNumber(factor.goals) : null,
      assists: factor ? comparatorNumber(factor.assists) : null,
      goalsAgainst: factor ? comparatorNumber(factor.goals_against) : null,
      cleanSheets: factor ? comparatorNumber(factor.clean_sheets) : null,
      saves: factor ? comparatorNumber(factor.saves) : null,
      penaltiesSaved: null, penaltiesTaken: null, penaltiesScored: null,
      penaltiesMissed: null, ownGoals: null,
      yellow: factor ? comparatorNumber(factor.yellow) : null,
      red: factor ? comparatorNumber(factor.red) : null,
      availability, estimate, privateCategory,
      nextFixtures: factor ? factor.next_fixtures : "",
      statsSource: factor && factor.fantamedia_source_name ? factor.fantamedia_source_name : "",
      statsUpdatedAt: factor ? factor.fantamedia_updated_at : null,
      factorUpdatedAt: factor ? factor.updated_at : null
    };
  });
  const free = availablePlayers().map((player) => {
    const stats = statsByPlayer.get(player.id) || null;
    const teams = interestedTeamNames(player.id);
    return {
      key: "free:" + player.id, kind: "free", id: player.id,
      name: player.name, role: player.role, club: player.team || "—",
      owner: "Svincolato", ownerId: null, statusLabel: "Svincolato",
      purchaseCost: null, quotation: comparatorNumber(player.quotation),
      interests: teams.length, interestedTeams: teams,
      pv: stats ? comparatorNumber(stats.partite_voto) : null,
      mediaVoto: stats ? comparatorNumber(stats.media_voto) : null,
      fantamedia: stats ? comparatorNumber(stats.fantamedia) : null,
      appearances: null, starts: null, minutes: null,
      goals: stats ? comparatorNumber(stats.goals_for) : null,
      assists: stats ? comparatorNumber(stats.assists) : null,
      goalsAgainst: stats ? comparatorNumber(stats.goals_against) : null,
      cleanSheets: null, saves: null,
      penaltiesSaved: stats ? comparatorNumber(stats.penalties_saved) : null,
      penaltiesTaken: stats ? comparatorNumber(stats.penalties_taken) : null,
      penaltiesScored: stats ? comparatorNumber(stats.penalties_scored) : null,
      penaltiesMissed: stats ? comparatorNumber(stats.penalties_missed) : null,
      ownGoals: stats ? comparatorNumber(stats.own_goals) : null,
      yellow: stats ? comparatorNumber(stats.yellow_cards) : null,
      red: stats ? comparatorNumber(stats.red_cards) : null,
      availability: null, estimate: null, privateCategory: null,
      nextFixtures: "",
      statsSource: stats ? stats.source_name : "",
      statsUpdatedAt: stats ? stats.updated_at : null,
      factorUpdatedAt: null
    };
  });
  return roster.concat(free).sort((a, b) =>
    ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) ||
    (b.fantamedia ?? -1) - (a.fantamedia ?? -1) ||
    a.name.localeCompare(b.name, "it"));
}
function comparatorBonusMalus(entry) {
  if (!entry || entry.pv === null || entry.pv <= 0) return null;
  const goalValue = { P: 3, D: 5, C: 4.5, A: 3 }[entry.role] || 3;
  let total = 0; let known = false;
  const add = (value, weight) => {
    const n = comparatorNumber(value);
    if (n !== null) { total += n * weight; known = true; }
  };
  add(entry.goals, goalValue); add(entry.assists, 1);
  add(entry.penaltiesSaved, 3); add(entry.penaltiesMissed, -3);
  add(entry.yellow, -0.5); add(entry.red, -1); add(entry.ownGoals, -2);
  if (entry.role === "P") add(entry.cleanSheets, 1);
  return known ? total / entry.pv : null;
}
function comparatorAvailabilityScore(entry) {
  if (!entry || entry.kind !== "roster" || !entry.availability) return null;
  const av = entry.availability;
  let score = { ok: 1, dubbio: 0.55, squalificato: 0.7, out: 0.15 }[av.status];
  if (score === undefined) score = 0.6;
  if (av.risk_level === "alto") score -= 0.2;
  else if (av.risk_level === "moderato") score -= 0.08;
  return Math.max(0, Math.min(1, score));
}
function comparatorVerdict(a, b) {
  if (!a || !b) return null;
  const clamp01 = (n) => Math.max(0, Math.min(1, n));
  const components = [];
  const addComponent = (label, weight, scoreA, scoreB) => {
    if (scoreA === null || scoreB === null) return;
    components.push({ label, weight, a: clamp01(scoreA), b: clamp01(scoreB) });
  };
  addComponent("fantamedia", 40,
    a.fantamedia === null ? null : (a.fantamedia - 5) / 3,
    b.fantamedia === null ? null : (b.fantamedia - 5) / 3);
  const maxPv = Math.max(a.pv || 0, b.pv || 0);
  addComponent("continuità (partite a voto)", 25,
    a.pv === null || !maxPv ? null : a.pv / maxPv,
    b.pv === null || !maxPv ? null : b.pv / maxPv);
  const bonusA = comparatorBonusMalus(a); const bonusB = comparatorBonusMalus(b);
  addComponent("bonus/malus per partita a voto", 20,
    bonusA === null ? null : 0.5 + bonusA / 4,
    bonusB === null ? null : 0.5 + bonusB / 4);
  addComponent("disponibilità nota", 10,
    comparatorAvailabilityScore(a), comparatorAvailabilityScore(b));
  if (a.kind === "roster" && b.kind === "roster" && a.estimate && b.estimate) {
    const maxValue = Math.max(a.estimate.value || 0, b.estimate.value || 0);
    addComponent("valore stimato resto stagione", 5,
      maxValue ? a.estimate.value / maxValue : null,
      maxValue ? b.estimate.value / maxValue : null);
  }
  const totalWeight = components.reduce((sum, c) => sum + c.weight, 0);
  if (!totalWeight) {
    return { scoreA: null, scoreB: null, components, label: "Dati insufficienti per un verdetto prudente", winner: null };
  }
  const scoreA = components.reduce((sum, c) => sum + c.a * c.weight, 0) / totalWeight * 100;
  const scoreB = components.reduce((sum, c) => sum + c.b * c.weight, 0) / totalWeight * 100;
  const diff = Math.abs(scoreA - scoreB);
  const lowSample = (a.pv !== null && a.pv < 4) || (b.pv !== null && b.pv < 4) ||
    a.fantamedia === null || b.fantamedia === null;
  let winner = null; let label = "Confronto sostanzialmente pari";
  if (diff >= 3) {
    winner = scoreA > scoreB ? a : b;
    label = (diff >= 9 ? "Vantaggio " : "Leggero vantaggio ") + winner.name;
  }
  if (lowSample) label += " · campione ridotto, giudizio prudente";
  const reasons = components
    .map((c) => ({ label: c.label, diff: (c.a - c.b) * c.weight / totalWeight * 100 }))
    .filter((c) => Math.abs(c.diff) >= 1)
    .sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff))
    .slice(0, 3)
    .map((c) => (c.diff > 0 ? a.name : b.name) + " avanti per " + c.label);
  return { scoreA, scoreB, components, label, winner, reasons, lowSample };
}
function comparatorOptionLabel(entry) {
  return entry.name + " · " + entry.role + " · " + entry.club + " · " +
    (entry.kind === "free" ? "Svincolato" : entry.owner) +
    (entry.fantamedia !== null ? " · Fm " + comparatorFormat(entry.fantamedia) : " · Fm —");
}
function comparatorFilteredEntries(entries, search, selectedKey) {
  const q = normalizeKey(search);
  return entries.filter((entry) => {
    if (entry.key === selectedKey) return true;
    if (state.comparatorStatus !== "ALL" && entry.kind !== state.comparatorStatus) return false;
    if (state.comparatorRole !== "ALL" && entry.role !== state.comparatorRole) return false;
    if (!q) return true;
    return normalizeKey(entry.name + " " + entry.club + " " + entry.owner + " " +
      entry.role + " " + entry.statusLabel).includes(q);
  });
}
function comparatorDefaultKeys(entries) {
  const own = entries.filter((e) => e.kind === "roster" && state.profile &&
    (isSuperAdmin() || e.ownerId === state.profile.id));
  const a = own.slice().sort((x, y) => (y.fantamedia ?? -1) - (x.fantamedia ?? -1))[0] ||
    entries.find((e) => e.kind === "roster") || entries[0];
  const b = entries.filter((e) => e.kind === "free" && a && e.role === a.role)
    .sort((x, y) => (y.fantamedia ?? -1) - (x.fantamedia ?? -1))[0] ||
    entries.find((e) => a && e.key !== a.key);
  return { a: a ? a.key : "", b: b ? b.key : "" };
}
function comparatorMetricRows(a, b) {
  const rows = [
    { label: "Fantamedia", a: a.fantamedia, b: b.fantamedia, decimals: 2 },
    { label: "Media voto", a: a.mediaVoto, b: b.mediaVoto, decimals: 2 },
    { label: "Partite a voto", a: a.pv, b: b.pv, decimals: 0 },
    { label: "Bonus/malus per Pv", a: comparatorBonusMalus(a), b: comparatorBonusMalus(b), decimals: 2 },
    { label: "Gol", a: a.goals, b: b.goals, decimals: 0 },
    { label: "Assist", a: a.assists, b: b.assists, decimals: 0 },
    { label: "Presenze", a: a.appearances, b: b.appearances, decimals: 0 },
    { label: "Titolarità", a: a.starts, b: b.starts, decimals: 0 },
    { label: "Minuti", a: a.minutes, b: b.minutes, decimals: 0 },
    { label: "Clean sheet", a: a.cleanSheets, b: b.cleanSheets, decimals: 0 },
    { label: "Parate", a: a.saves, b: b.saves, decimals: 0 },
    { label: "Gol subiti", a: a.goalsAgainst, b: b.goalsAgainst, decimals: 0, lower: true },
    { label: "Rigori parati", a: a.penaltiesSaved, b: b.penaltiesSaved, decimals: 0 },
    { label: "Rigori calciati", a: a.penaltiesTaken, b: b.penaltiesTaken, decimals: 0 },
    { label: "Rigori segnati", a: a.penaltiesScored, b: b.penaltiesScored, decimals: 0 },
    { label: "Rigori sbagliati", a: a.penaltiesMissed, b: b.penaltiesMissed, decimals: 0, lower: true },
    { label: "Ammonizioni", a: a.yellow, b: b.yellow, decimals: 0, lower: true },
    { label: "Espulsioni", a: a.red, b: b.red, decimals: 0, lower: true },
    { label: "Autogol", a: a.ownGoals, b: b.ownGoals, decimals: 0, lower: true }
  ];
  return rows.filter((row) => row.a !== null || row.b !== null);
}
function comparatorIdentityHtml(entry, side) {
  const price = entry.kind === "free"
    ? "Quotazione listone: <strong>" + comparatorFormat(entry.quotation, 0) + "</strong>"
    : "Costo acquisto (non quotazione attuale): <strong>" + comparatorFormat(entry.purchaseCost, 0) + "</strong>";
  const extra = entry.kind === "free"
    ? "Società interessate: <strong>" + entry.interests + "</strong>" +
      (entry.interestedTeams.length ? " (" + escapeHtml(entry.interestedTeams.join(", ")) + ")" : "") +
      (entry.interests >= 2
        ? "<br>" + escapeHtml(autoAuctionStatusText(
            state.players.find((player) => player.id === entry.id) || entry))
        : "") +
      "<br><small>L’interesse è una preferenza non vincolante.</small>"
    : "Valore stimato resto stagione: <strong>" +
      (entry.estimate && entry.estimate.matched ? comparatorFormat(entry.estimate.value, 0) : "—") + "</strong>" +
      (entry.privateCategory
        ? "<br>Stato titolarità (privato): <strong>" +
          escapeHtml(entry.privateCategory.categoryLabel) + "</strong> · " +
          escapeHtml(entry.privateCategory.reason)
        : (!isSuperAdmin() && entry.ownerId !== state.profile.id
          ? "<br><small>Stato titolarità: categoria privata della società proprietaria.</small>" : ""));
  const availability = entry.kind === "roster" && entry.availability
    ? "<br>Disponibilità: <strong>" + escapeHtml(entry.availability.status === "ok"
        ? "disponibile" : entry.availability.status) + "</strong>" +
      (entry.availability.note ? " — " + escapeHtml(entry.availability.note) : "") +
      "<br>Rischio infortuni: <strong>" + escapeHtml(riskLabel(entry.availability.risk_level)) + "</strong>"
    : entry.kind === "free" ? "<br><small>Disponibilità/rischio: non presenti nei dati svincolati.</small>" : "";
  return '<article class="comparator-identity is-' + side + '">' +
    '<span class="role-badge role-' + escapeHtml(entry.role) + '">' + escapeHtml(entry.role) + "</span>" +
    "<div><h3>" + escapeHtml(entry.name) + "</h3>" +
    "<p><strong>" + escapeHtml(entry.club) + "</strong> · " + escapeHtml(ROLE_NAMES[entry.role] || entry.role) +
    "<br>" + escapeHtml(entry.statusLabel) + "<br>" + price + "<br>" + extra + availability +
    (entry.nextFixtures ? "<br><small>Prossime avversarie: " + escapeHtml(entry.nextFixtures) + "</small>" : "") +
    "</p></div></article>";
}
function comparatorMetricHtml(row) {
  const a = comparatorNumber(row.a); const b = comparatorNumber(row.b);
  let winner = "";
  if (a !== null && b !== null && a !== b) {
    winner = row.lower ? (a < b ? "a" : "b") : (a > b ? "a" : "b");
  }
  const max = Math.max(Math.abs(a || 0), Math.abs(b || 0), 0.0001);
  const width = (value) => value === null ? 0 : Math.max(4, Math.abs(value) / max * 100);
  const cell = (value, side) =>
    '<div class="comparator-metric-value is-' + side + (winner === side ? " is-winner" : "") + '">' +
    "<strong>" + comparatorFormat(value, row.decimals) + "</strong>" +
    '<span class="comparator-bar"><span style="width:' + width(value).toFixed(1) + '%"></span></span></div>';
  return '<div class="comparator-metric-row">' + cell(a, "a") +
    '<div class="comparator-metric-label">' + escapeHtml(row.label) + "</div>" + cell(b, "b") + "</div>";
}
function renderComparator() {
  const resultEl = $("#comparator-result");
  if (!resultEl || !state.profile) return;
  const entries = comparatorEntries();
  if (!state.comparatorInitialized && entries.length) {
    const defaults = comparatorDefaultKeys(entries);
    state.comparatorA = defaults.a; state.comparatorB = defaults.b;
    state.comparatorInitialized = true;
  }
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  if (!byKey.has(state.comparatorA)) state.comparatorA = entries[0] ? entries[0].key : "";
  if (!byKey.has(state.comparatorB) || state.comparatorB === state.comparatorA) {
    const other = entries.find((entry) => entry.key !== state.comparatorA);
    state.comparatorB = other ? other.key : "";
  }
  [["a", state.comparatorSearchA, state.comparatorA],
   ["b", state.comparatorSearchB, state.comparatorB]].forEach(([side, search, selected]) => {
    const select = $("#comparator-player-" + side);
    if (!select) return;
    const options = comparatorFilteredEntries(entries, search, selected);
    select.innerHTML = options.map((entry) =>
      '<option value="' + escapeHtml(entry.key) + '">' +
      escapeHtml(comparatorOptionLabel(entry)) + "</option>").join("");
    select.value = selected;
  });
  $$("[data-comparator-status]").forEach((btn) =>
    btn.classList.toggle("is-active", btn.dataset.comparatorStatus === state.comparatorStatus));
  $$("[data-comparator-role]").forEach((btn) =>
    btn.classList.toggle("is-active", btn.dataset.comparatorRole === state.comparatorRole));
  const rosterCount = entries.filter((e) => e.kind === "roster").length;
  const freeCount = entries.filter((e) => e.kind === "free").length;
  const statsCount = state.freeAgentStats.length;
  const countEl = $("#comparator-count");
  if (countEl) countEl.textContent = rosterCount + " giocatori in rosa · " + freeCount +
    " svincolati · statistiche svincolati caricate per " + statsCount + "/" + freeCount + ".";
  const a = byKey.get(state.comparatorA); const b = byKey.get(state.comparatorB);
  if (!a || !b) {
    resultEl.innerHTML = '<article class="card"><p class="muted">Dati non ancora disponibili per il confronto.</p></article>';
    state.lastComparator = null;
    return;
  }
  const verdict = comparatorVerdict(a, b);
  state.lastComparator = { a, b, verdict };
  const roleWarning = a.role !== b.role
    ? '<p class="alert alert-warning"><strong>Ruoli diversi:</strong> il confronto è meno omogeneo, perché bonus, malus e compiti in campo cambiano per ruolo.</p>'
    : "";
  const scoreHtml = verdict.scoreA === null ? "" :
    '<div class="comparator-scores"><span><strong>' + comparatorFormat(verdict.scoreA, 0) +
    "</strong><small>" + escapeHtml(a.name) + '</small></span><span class="comparator-score-vs">indice confronto</span><span><strong>' +
    comparatorFormat(verdict.scoreB, 0) + "</strong><small>" + escapeHtml(b.name) + "</small></span></div>";
  resultEl.innerHTML =
    '<article class="card comparator-result-card">' +
      '<div class="comparator-identities">' + comparatorIdentityHtml(a, "a") +
      comparatorIdentityHtml(b, "b") + "</div>" + roleWarning +
      '<div class="comparator-verdict"><p class="eyebrow">Verdetto orientativo</p><h3>' +
      escapeHtml(verdict.label) + "</h3>" + scoreHtml +
      (verdict.reasons && verdict.reasons.length
        ? "<ul>" + verdict.reasons.map((reason) => "<li>" + escapeHtml(reason) + "</li>").join("") + "</ul>"
        : "<p class=\"muted\">Nessun criterio separa nettamente i due giocatori.</p>") +
      "</div>" +
      '<div class="comparator-metrics">' +
      comparatorMetricRows(a, b).map(comparatorMetricHtml).join("") + "</div>" +
      '<p class="muted comparator-note">Barre relative tra i due giocatori; il valore evidenziato vince la singola metrica. “—” significa dato non disponibile, non zero inventato.</p>' +
    "</article>";
  const method = $("#comparator-method");
  if (method) {
    const freeDates = state.freeAgentStats.map((row) => row.updated_at).filter(Boolean).sort();
    const rosterDates = state.tradeFactors.map((row) => row.fantamedia_updated_at).filter(Boolean).sort();
    method.innerHTML =
      "<p><strong>Criteri del verdetto:</strong> fantamedia 40%, continuità in partite a voto 25%, " +
      "bonus/malus per partita a voto 20%, disponibilità nota 10% e, solo tra due giocatori in rosa, " +
      "valore stimato resto stagione 5%. Se un criterio manca per uno dei due, viene escluso e i pesi " +
      "restanti vengono riproporzionati. Costo acquisto, quotazione listone e numero di interessi sono " +
      "mostrati come contesto ma non determinano il verdetto. L’indice è una sintesi prudente, non una previsione certa.</p>" +
      "<p><strong>Fonti.</strong> Svincolati: statistiche leggere da file fornito/caricato dal SUPER ADMIN" +
      ". Giocatori in rosa: Pv/media voto/fantamedia da import assistito" +
      "; presenze, titolarità, minuti e dettagli stagionali dai fattori già presenti nel portale; disponibilità, " +
      "rischio, calendario e valore resto stagione sono dati/stime interni del portale.</p>" +
      "<p><strong>Privacy.</strong> La categoria di stato titolarità compare solo per la propria rosa o in vista SUPER ADMIN; " +
      "per le rose altrui resta privata e non entra nel verdetto.</p>";
  }
}
function comparatorSummaryText() {
  const current = state.lastComparator;
  if (!current) return "";
  const { a, b, verdict } = current;
  const lines = [
    "COMPARATORE — PORTALE INTERATTIVO FANTA CASTRONUOVO",
    a.name + " (" + a.role + " · " + a.club + " · " + a.statusLabel + ") VS " +
      b.name + " (" + b.role + " · " + b.club + " · " + b.statusLabel + ")",
    "Fantamedia: " + comparatorFormat(a.fantamedia) + " vs " + comparatorFormat(b.fantamedia) +
      " · Pv: " + comparatorFormat(a.pv, 0) + " vs " + comparatorFormat(b.pv, 0),
    "Verdetto orientativo: " + verdict.label +
      (verdict.scoreA === null ? "" : " (" + comparatorFormat(verdict.scoreA, 0) +
        "–" + comparatorFormat(verdict.scoreB, 0) + ")")
  ];
  (verdict.reasons || []).forEach((reason) => lines.push("• " + reason));
  if (a.role !== b.role) lines.push("Attenzione: ruoli diversi, confronto meno omogeneo.");
  return lines.join("\n");
}
async function copyComparatorSummary() {
  const text = comparatorSummaryText();
  if (!text) { toast("Confronto non ancora disponibile.", "error"); return; }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement("textarea");
      area.value = text; area.style.position = "fixed"; area.style.opacity = "0";
      document.body.appendChild(area); area.select();
      document.execCommand("copy"); area.remove();
    }
    toast("Confronto copiato: incollalo dove vuoi.", "success");
  } catch (_) {
    toast("Copia non riuscita in questo browser.", "error");
  }
}
window.FantaComparator = { verdict: comparatorVerdict, bonusMalus: comparatorBonusMalus };


/* ---------- Stato titolarità interno per Comparatore, PRIVATO ---------- */
function lineupOverrideRowFor(player) {
  if (!player) return null;
  const key = tradePlayerKey(player.name);
  return state.lineupStatus.find((r) => r.player_key === key) || null;
}
function lineupOverrideFor(player) {
  const row = lineupOverrideRowFor(player);
  if (!row) return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}
function lineupPlayedRounds() {
  const values = state.tradeFactors.map((f) =>
    Math.max(Number(f.starts || 0), Number(f.mp || 0))).filter(Number.isFinite);
  return values.length ? Math.max(1, ...values) : 15;
}
function lineupTeamIdForPage(prefix) {
  let teamId = state.profile.id;
  if (!isSuperAdmin()) return teamId;
  const adminBox = $("#" + prefix + "-admin-team");
  if (adminBox) adminBox.hidden = false;
  const select = $("#" + prefix + "-team-select");
  if (!select) return teamId;
  const teams = tradeTeams().filter((team) => rosterForTeam(team.id).length);
  const current = select.value;
  select.innerHTML = teams.map((team) =>
    '<option value="' + escapeHtml(team.id) + '">' + escapeHtml(team.team_name) + "</option>").join("");
  if (teams.some((team) => team.id === current)) select.value = current;
  return select.value || (teams[0] && teams[0].id) || teamId;
}
/* ---------- Fantametric: file Excel rosa, nessun invio automatico ---------- */
function fantametricRosterRows(roster, factors) {
  const order = { P: 0, D: 1, C: 2, A: 3 };
  const factorByKey = new Map((factors || []).map((f) => [f.player_key, f]));
  const keyFor = (name) => String(name || "").replace(/ø/gi, "o").replace(/ð/gi, "d")
    .replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return (roster || []).slice()
    .sort((a, b) => (order[a.role] - order[b.role]) ||
      String(a.name).localeCompare(String(b.name), "it"))
    .map((player) => {
      const factor = factorByKey.get(keyFor(player.name));
      return [String((factor && factor.matched_name) || player.name || "").trim(), player.role];
    })
    .filter((row) => row[0] && row[1]);
}
function fantametricXmlEscape(value) {
  return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function fantametricSheetName(name, fallback) {
  const clean = String(name || fallback || "Rosa").replace(/[\\/?*\[\]:]/g, " ").replace(/\s+/g, " ").trim();
  return (clean || "Rosa").slice(0, 31);
}
function fantametricSheetXml(rows) {
  const cell = (value, row, col) => {
    const ref = String.fromCharCode(64 + col) + row;
    return '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' +
      fantametricXmlEscape(value) + "</t></is></c>";
  };
  const body = rows.map((row, index) => '<row r="' + (index + 1) + '">' +
    row.map((value, col) => cell(value, index + 1, col + 1)).join("") + "</row>").join("");
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<cols><col min="1" max="1" width="34" customWidth="1"/><col min="2" max="2" width="12" customWidth="1"/></cols>' +
    "<sheetData>" + body + "</sheetData></worksheet>";
}
function fantametricCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function fantametricZipBlob(files) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  const push = (bytes) => { chunks.push(bytes); offset += bytes.length; };
  const u16 = (value) => new Uint8Array([value & 255, (value >>> 8) & 255]);
  const u32 = (value) => new Uint8Array([value & 255, (value >>> 8) & 255,
    (value >>> 16) & 255, (value >>> 24) & 255]);
  files.forEach((file) => {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.content);
    const crc = fantametricCrc32(data);
    const localOffset = offset;
    push(u32(0x04034b50)); push(u16(20)); push(u16(0x0800)); push(u16(0));
    push(u16(0)); push(u16(0)); push(u32(crc)); push(u32(data.length)); push(u32(data.length));
    push(u16(name.length)); push(u16(0)); push(name); push(data);
    central.push({ name, crc, size: data.length, localOffset });
  });
  const centralStart = offset;
  central.forEach((file) => {
    push(u32(0x02014b50)); push(u16(20)); push(u16(20)); push(u16(0x0800)); push(u16(0));
    push(u16(0)); push(u16(0)); push(u32(file.crc)); push(u32(file.size)); push(u32(file.size));
    push(u16(file.name.length)); push(u16(0)); push(u16(0)); push(u16(0)); push(u16(0));
    push(u32(0)); push(u32(file.localOffset)); push(file.name);
  });
  const centralSize = offset - centralStart;
  push(u32(0x06054b50)); push(u16(0)); push(u16(0)); push(u16(central.length));
  push(u16(central.length)); push(u32(centralSize)); push(u32(centralStart)); push(u16(0));
  return new Blob(chunks, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
function fantametricWorkbookBlob(sheets) {
  const safeSheets = sheets.map((sheet, index) => ({
    name: fantametricSheetName(sheet.name, "Rosa " + (index + 1)),
    rows: sheet.rows
  }));
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    safeSheets.map((_, index) => '<Override PartName="/xl/worksheets/sheet' + (index + 1) +
      '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join("") + "</Types>";
  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    safeSheets.map((sheet, index) => '<sheet name="' + fantametricXmlEscape(sheet.name) +
      '" sheetId="' + (index + 1) + '" r:id="rId' + (index + 1) + '"/>').join("") + "</sheets></workbook>";
  const workbookRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    safeSheets.map((_, index) => '<Relationship Id="rId' + (index + 1) +
      '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
      (index + 1) + '.xml"/>').join("") + "</Relationships>";
  return fantametricZipBlob([
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "_rels/.rels", content: rootRels },
    { name: "xl/workbook.xml", content: workbook },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRels },
    ...safeSheets.map((sheet, index) => ({
      name: "xl/worksheets/sheet" + (index + 1) + ".xml",
      content: fantametricSheetXml(sheet.rows)
    }))
  ]);
}
function fantametricFileSlug(value) {
  return String(value || "societa").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "societa";
}
function fantametricTeamId(prefix) {
  if (!state.profile) return "";
  if (!isSuperAdmin()) return state.profile.id;
  const select = $("#" + prefix + "-team-select");
  const teams = tradeTeams().filter((team) => rosterForTeam(team.id).length);
  if (select && teams.some((team) => team.id === select.value)) return select.value;
  return teams[0] ? teams[0].id : state.profile.id;
}
function renderFantametricCard(prefix, teamId) {
  const teamEl = $("#" + prefix + "-fantametric-team");
  const countEl = $("#" + prefix + "-fantametric-count");
  const button = $('[data-fantametric-download="' + prefix + '"]');
  const leagueButton = $('[data-fantametric-league-download="' + prefix + '"]');
  const status = $("#" + prefix + "-fantametric-status");
  if (!teamEl || !countEl || !button || !status) return;
  const roster = rosterForTeam(teamId);
  const previousTeamId = button.dataset.teamId || "";
  button.dataset.teamId = teamId || "";
  teamEl.textContent = teamId ? teamNameById(teamId) : "la tua società";
  countEl.textContent = roster.length + (roster.length === 1 ? " giocatore" : " giocatori");
  button.disabled = roster.length !== 25;
  button.textContent = isSuperAdmin() ? "↓ Scarica file rosa selezionata" : "↓ Scarica file della mia rosa";
  if (leagueButton) {
    const teams = tradeTeams().filter((team) => rosterForTeam(team.id).length === 25);
    leagueButton.disabled = teams.length !== 8;
  }
  if (roster.length !== 25) {
    status.textContent = "Rosa non completa nel portale (" + roster.length +
      "/25): il file per Fantametric sarà disponibile quando la rosa sarà completa.";
  } else if (!previousTeamId || previousTeamId !== teamId) {
    status.textContent = "Nessun dato viene inviato automaticamente: il file Excel viene creato sul tuo dispositivo solo quando premi il pulsante.";
  }
}
function downloadFantametricWorkbook(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadFantametricRoster(prefix) {
  const teamId = fantametricTeamId(prefix);
  const roster = rosterForTeam(teamId);
  const status = $("#" + prefix + "-fantametric-status");
  const rows = fantametricRosterRows(roster, state.tradeFactors);
  if (!teamId || roster.length !== 25 || rows.length !== 25) {
    if (status) status.textContent = "Rosa non completa: servono 25 giocatori prima di creare il file per Fantametric.";
    toast("Rosa non completa: file Fantametric non disponibile.", "error");
    return;
  }
  const teamName = teamNameById(teamId);
  const blob = fantametricWorkbookBlob([{ name: teamName, rows: [["Nome", "Ruolo"], ...rows] }]);
  const filename = "rosa-" + fantametricFileSlug(teamName) + "-fantametric.xlsx";
  downloadFantametricWorkbook(blob, filename);
  if (status) status.textContent = "File " + filename + " scaricato: contiene solo la rosa di " + teamName +
    " (25 giocatori). Ora premi “Apri Fantametric ↗” e importalo nella tua squadra Classic.";
  toast("File rosa Fantametric scaricato: 25 giocatori.", "success");
}
function downloadFantametricLeague(prefix) {
  const status = $("#" + prefix + "-fantametric-status");
  const teams = tradeTeams().filter((team) => rosterForTeam(team.id).length === 25);
  if (teams.length !== 8) {
    if (status) status.textContent = "File completo non disponibile: servono le 8 rose complete da 25 giocatori.";
    toast("File completo rose lega non disponibile.", "error");
    return;
  }
  const sheets = teams.map((team) => ({
    name: team.team_name,
    rows: [["Nome", "Ruolo"], ...fantametricRosterRows(rosterForTeam(team.id), state.tradeFactors)]
  }));
  if (sheets.some((sheet) => sheet.rows.length !== 26)) {
    if (status) status.textContent = "Non riesco a preparare tutte le rose: controlla i dati nel portale e riprova.";
    toast("Preparazione file completo non riuscita.", "error");
    return;
  }
  downloadFantametricWorkbook(fantametricWorkbookBlob(sheets), "rose-lega-fanta-castronuovo.xlsx");
  if (status) status.textContent = "File completo scaricato: 8 fogli, uno per società, 200 giocatori. " +
    "Per configurare Fantametric importa però il file della singola società, non il file completo in una sola squadra.";
  toast("File completo rose lega scaricato: 8 squadre.", "success");
}
window.FantaFantametric = { rosterRows: fantametricRosterRows, workbookBlob: fantametricWorkbookBlob };
function renderAnalisiSquadra() {
  if (!$("#view-analysis") || !state.profile) return;
  const teamId = lineupTeamIdForPage("analysis");
  if (!isSuperAdmin()) {
    const adminBox = $("#analysis-admin-team");
    if (adminBox) adminBox.hidden = true;
  }
  renderFantametricCard("analysis", teamId);
}

/* ---------- Admin: importazione rose CSV ---------- */
function splitCsvLine(line, delimiter) {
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
}
function parseRosterCsv(text, profiles) {
  const teams = (profiles || state.profiles).filter((p) => p.role === "admin");
  const lines = String(text || "").replace(/^\uFEFF/, "")
    .split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) return { rows: [], credits: [], errors: ["File CSV vuoto."] };
  const delimiter = lines[0].includes(";") ? ";" : ",";
  const header = splitCsvLine(lines[0], delimiter)
    .map((h) => normalizeKey(h).replace(/[\s_]+/g, ""));
  const column = (...names) => header.findIndex((h) => names.includes(h));
  const idx = {
    team: column("squadra", "squadrafanta", "team"),
    name: column("giocatore", "nome", "calciatore"),
    role: column("ruolo"),
    club: column("club", "squadraclub", "provenienza", "squadrareale"),
    quotation: column("quotazione", "valore", "prezzo", "quotazioneattuale", "prezzodiacquisto"),
    credits: column("creditiresidui", "crediti", "creditiresiduiattuali")
  };
  if (idx.team < 0 || idx.name < 0 || idx.role < 0 || idx.quotation < 0) {
    return { rows: [], credits: [], errors: [
      "Intestazione CSV non valida. Attesa: Squadra,Giocatore,Ruolo,Club,Quotazione " +
      "(CreditiResidui facoltativa)."
    ] };
  }
  const roleMap = {
    p: "P", portiere: "P", d: "D", difensore: "D",
    c: "C", centrocampista: "C", a: "A", attaccante: "A"
  };
  const rows = []; const errors = [];
  const seenPlayers = new Map();
  const creditsByTeam = new Map();
  lines.slice(1).forEach((line, index) => {
    const rowNumber = index + 2;
    const cells = splitCsvLine(line, delimiter);
    const get = (i) => (i >= 0 && cells[i] !== undefined ? String(cells[i]).trim() : "");
    const teamName = get(idx.team);
    const name = get(idx.name);
    const role = roleMap[normalizeKey(get(idx.role))] || "";
    const club = get(idx.club);
    const quotation = Number(get(idx.quotation).replace(",", "."));
    const team = teams.find((t) =>
      normalizeKey(t.team_name) === normalizeKey(teamName) ||
      normalizeKey(t.username) === normalizeKey(teamName));
    if (!team) {
      errors.push("Riga " + rowNumber + ": squadra \"" + teamName +
        "\" non trovata tra gli account (usa il nome esatto).");
      return;
    }
    if (!name) { errors.push("Riga " + rowNumber + ": giocatore mancante."); return; }
    if (!role) {
      errors.push("Riga " + rowNumber + " (" + name + "): ruolo non valido, usa P, D, C oppure A.");
      return;
    }
    if (!Number.isFinite(quotation) || quotation < 0) {
      errors.push("Riga " + rowNumber + " (" + name + "): quotazione non valida.");
      return;
    }
    const playerKey = normalizeKey(name);
    if (seenPlayers.has(playerKey)) {
      errors.push("Riga " + rowNumber + " (" + name + "): giocatore già presente in " +
        seenPlayers.get(playerKey) + "; ogni giocatore può stare in una sola rosa.");
      return;
    }
    seenPlayers.set(playerKey, team.team_name);
    rows.push({
      profile_id: team.id, team_name: team.team_name,
      name, role, club, quotation
    });
    const rawCredits = get(idx.credits);
    if (idx.credits >= 0 && rawCredits !== "") {
      const credits = Number(rawCredits.replace(",", "."));
      if (!Number.isFinite(credits) || credits < 0) {
        errors.push("Riga " + rowNumber + " (" + name + "): crediti residui non validi.");
        return;
      }
      if (creditsByTeam.has(team.id) && creditsByTeam.get(team.id).credits !== credits) {
        errors.push("Crediti residui incoerenti per " + team.team_name +
          ": usa lo stesso valore su tutte le righe della squadra.");
        return;
      }
      creditsByTeam.set(team.id, {
        profile_id: team.id, team_name: team.team_name, credits
      });
    }
  });
  return { rows, credits: Array.from(creditsByTeam.values()), errors };
}
function renderRosterAdmin() {
  const box = $("#roster-summary");
  if (!box) return;
  if (!state.rostersAvailable || !state.rosterPlayers.length) {
    box.innerHTML = '<div class="empty-state"><p>Nessuna rosa caricata: Analisi avanzata squadra e Comparatore ' +
      "mostra lo stato vuoto finché non importi il CSV delle rose.</p></div>";
    return;
  }
  box.innerHTML = tradeTeams().map((team) => {
    const roster = rosterForTeam(team.id);
    const residual = residualCreditsFor(team.id);
    const byRole = ROLE_ORDER.map((role) =>
      role + " " + roster.filter((p) => p.role === role).length).join(" · ");
    return '<div class="compact-row"><div><strong>' + escapeHtml(team.team_name) +
      "</strong><br><small>" + escapeHtml(byRole) + "</small></div>" +
      '<span class="interest-count">' + roster.length + " giocatori" +
      (residual !== null ? " · " + escapeHtml(formatTradeValue(residual)) + " crediti disponibili (attuali + 100)" : "") +
      "</span></div>";
  }).join("");
}
async function handleRosterCsvImport(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const report = $("#roster-report");
  report.hidden = false;
  report.className = "alert";
  report.textContent = "Lettura CSV rose…";
  try {
    const text = await file.text();
    const { rows, credits, errors } = parseRosterCsv(text, state.profiles);
    if (errors.length) {
      report.className = "alert alert-error";
      report.innerHTML = "<strong>Importazione annullata, nulla è stato modificato:</strong><br>" +
        errors.map(escapeHtml).join("<br>");
      return;
    }
    const teamsCount = new Set(rows.map((r) => r.profile_id)).size;
    const ok = await confirmDialog("Importare le rose?",
      "Importi " + rows.length + " giocatori di " + teamsCount +
      " squadre, sostituendo integralmente le rose attuali." +
      (credits.length
        ? " Verranno aggiornati anche i crediti attuali dichiarati di " + credits.length + " squadre (disponibili = attuali + 100 gennaio)."
        : " La colonna crediti attuali manca: quelli già salvati restano invariati."),
      "Importa rose");
    if (!ok) {
      report.className = "alert alert-warning";
      report.textContent = "Importazione annullata: rose attuali invariate.";
      return;
    }
    setLoading(true, "Importazione rose…");
    const { data, error } = await sb.rpc("import_rosters", {
      p_players: rows.map((r) => ({
        profile_id: r.profile_id, name: r.name, role: r.role,
        club: r.club, quotation: r.quotation
      })),
      p_credits: credits.map((c) => ({
        profile_id: c.profile_id, credits: c.credits
      }))
    });
    if (error) throw error;
    report.className = "alert alert-success";
    report.innerHTML = "<strong>Rose importate:</strong> " +
      escapeHtml(String(data && data.players !== undefined ? data.players : rows.length)) +
      " giocatori di " + teamsCount + " squadre. Rose aggiornate per Analisi avanzata squadra e Comparatore.";
    toast("Rose importate per Analisi avanzata squadra e Comparatore.", "success");
    await loadAll();
  } catch (error) {
    report.className = "alert alert-error";
    report.textContent = friendlyError(error, "Importazione rose non riuscita.");
  } finally { setLoading(false); }
}

/* ---------- Admin: fattori scambi / disponibilita' ---------- */
function renderTradeAdmin() {
  const box = $("#trade-admin-summary");
  if (!box || !isSuperAdmin()) return;
  const matched = state.tradeFactors.length;
  const fantasyLoaded = state.tradeFactors.filter((f) =>
    f.fantamedia !== null && f.fantamedia !== undefined).length;
  const nonOk = state.tradeAvailability.filter((a) => a.status !== "ok").length;
  const updated = tradeDataUpdatedAt();
  box.innerHTML = state.factorsAvailable
    ? '<div class="compact-row"><div><strong>Fattori caricati per ' + matched +
      ' giocatori</strong><br><small>Non disponibili/in dubbio/squalificati: ' + nonOk +
      " · Fantamedia assistita caricata: " + fantasyLoaded + "/200" +
      " · Statistiche svincolati Comparatore: " + state.freeAgentStats.length + "/" + state.players.length +
      " · Dati aggiornati il " + escapeHtml(updated ? formatDate(updated) : "—") +
      (state.lastSync ? " · Ultima sincronizzazione: " + escapeHtml(formatDate(state.lastSync.created_at)) : "") +
      '</small></div><span class="interest-count">' + matched + "/200</span></div>"
    : '<div class="empty-state"><p>Fattori non ancora caricati: usa "Aggiorna fattori" (statistiche + calendario da fonti pubbliche lecite).</p></div>';
  const select = $("#availability-player");
  if (select && state.rosterPlayers.length) {
    const current = select.value;
    const players = state.rosterPlayers.slice()
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "it"));
    select.innerHTML = players.map((pl) => {
      const av = availabilityForPlayer(pl);
      const badge = statusBadgeText(av);
      return '<option value="' + escapeHtml(pl.id) + '">' + escapeHtml(pl.name) +
        " (" + escapeHtml(pl.role) + " · " + escapeHtml(teamNameById(pl.profile_id)) + ")" +
        (badge ? " · " + escapeHtml(badge) : "") + "</option>";
    }).join("");
    if (players.some((pl) => pl.id === current)) select.value = current;
    fillAvailabilityForm();
  }
}
function fillAvailabilityForm() {
  const select = $("#availability-player");
  if (!select || !select.value) return;
  const player = state.rosterPlayers.find((pl) => pl.id === select.value);
  if (!player) return;
  const av = availabilityForPlayer(player) || {};
  $("#availability-status").value = av.status || "ok";
  $("#availability-missed").value = av.missed_rounds ?? 0;
  $("#availability-return").value = av.return_label || "";
  $("#availability-note").value = av.note || "";
  $("#availability-risk").value = av.risk_level || "dati_insufficienti";
  $("#availability-risk-note").value = av.risk_note || "";
  $("#availability-source").value = av.source_url || "";
}
async function handleAvailabilitySave(event) {
  event.preventDefault();
  const player = state.rosterPlayers.find((pl) => pl.id === $("#availability-player").value);
  if (!player) return;
  const row = {
    player_key: tradePlayerKey(player.name), roster_name: player.name,
    status: $("#availability-status").value,
    missed_rounds: Number($("#availability-missed").value || 0),
    return_label: $("#availability-return").value.trim(),
    note: $("#availability-note").value.trim(),
    risk_level: $("#availability-risk").value,
    risk_note: $("#availability-risk-note").value.trim(),
    source_name: "Editor Super Admin",
    source_url: $("#availability-source").value.trim(),
    updated_at: new Date().toISOString()
  };
  setLoading(true, "Salvataggio disponibilita'…");
  try {
    const { error } = await sb.from("player_availability").upsert(row);
    if (error) throw error;
    toast("Disponibilita' aggiornata per " + player.name + ".", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error), "error"); }
  finally { setLoading(false); }
}
function parseAssistedFantasyStatsTable(table, options = {}) {
  const rowsIn = (table || []).filter((row) =>
    Array.isArray(row) && row.some((cell) => String(cell ?? "").trim() !== ""));
  if (!rowsIn.length) return { rows: [], freeRows: [], freeWarnings: [], errors: ["File statistiche vuoto."] };
  const normHeader = (value) => normalizeKey(value).replace(/\+/g, "plus").replace(/-/g, "minus").replace(/[^a-z0-9]/g, "");
  let headerRow = -1; let indexes = null;
  for (let i = 0; i < Math.min(rowsIn.length, 5); i++) {
    const headers = rowsIn[i].map(normHeader);
    const col = (...names) => headers.findIndex((h) => names.includes(h));
    const candidate = {
      name: col("giocatore", "nome", "player", "calciatore"),
      role: col("r", "ruolo"),
      club: col("squadra", "club", "team"),
      fantamedia: col("fantamedia", "fm"),
      mediaVoto: col("mediavoto", "mv", "media"),
      partiteVoto: col("partitevoto", "pv", "presenzeavoto", "partite"),
      quotation: col("quotazioneattuale", "quotazione", "qa"),
      fvm: col("fvm", "fantavaloredimercato"),
      sourceId: col("id"),
      goalsFor: col("gf", "golfatti"), goalsAgainst: col("gs", "golsubiti"),
      penaltiesSaved: col("rp", "rigoriparati"), penaltiesTaken: col("rc", "rigoricalciati"),
      penaltiesScored: col("rplus", "rigorisegnati"), penaltiesMissed: col("rminus", "rigorisbagliati"),
      assists: col("ass", "assist"), yellow: col("amm", "ammonizioni"),
      red: col("esp", "espulsioni"), ownGoals: col("au", "autogol")
    };
    if (candidate.name >= 0 && (candidate.fantamedia >= 0 || candidate.mediaVoto >= 0)) {
      headerRow = i; indexes = candidate; break;
    }
  }
  if (!indexes) {
    return { rows: [], freeRows: [], freeWarnings: [], errors: ["Intestazione non valida: servono Nome/Giocatore e almeno Fm/Fantamedia oppure Mv/MediaVoto. Colonne facoltative: R, Squadra, Pv/PartiteVoto, QuotazioneAttuale, FVM."] };
  }
  const rosterByKey = new Map(state.rosterPlayers.map((pl) => [tradePlayerKey(pl.name), pl]));
  const factorByKey = new Map(state.tradeFactors.map((f) => [f.player_key, f]));
  const seen = new Set(); const rows = []; const errors = [];
  const freeRows = []; const freeWarnings = []; const seenFree = new Set();
  const freeByKey = new Map();
  state.players.forEach((player) => {
    const freeKey = tradePlayerKey(player.name) + "|" + player.role + "|" + normalizeKey(player.team);
    if (!freeByKey.has(freeKey)) freeByKey.set(freeKey, []);
    freeByKey.get(freeKey).push(player);
  });
  const num = (raw) => {
    if (typeof raw === "number") return raw;
    const value = String(raw ?? "").trim().replace(",", ".");
    return value === "" ? null : Number(value);
  };
  rowsIn.slice(headerRow + 1).forEach((cells, offset) => {
    const rowNumber = headerRow + offset + 2;
    const name = String(cells[indexes.name] ?? "").trim();
    if (!name) return;
    const player = rosterByKey.get(tradePlayerKey(name));
    if (!player) {
      if (!options.allSerieA) {
        errors.push("Riga " + rowNumber + ": giocatore non in rosa o non abbinato (" + name + ").");
        return;
      }
      /* Svincolati Comparatore: matching rigoroso e univoco nome+ruolo+club.
         Un mancato abbinamento non annulla l'import rose e non inventa dati. */
      const role = indexes.role >= 0 ? String(cells[indexes.role] ?? "").trim().toUpperCase() : "";
      const club = indexes.club >= 0 ? String(cells[indexes.club] ?? "").trim() : "";
      const freeKey = tradePlayerKey(name) + "|" + role + "|" + normalizeKey(club);
      const matches = freeByKey.get(freeKey) || [];
      if (!matches.length) return;
      if (matches.length !== 1 || seenFree.has(matches[0].id)) {
        freeWarnings.push(name + " (" + role + " · " + club + "): abbinamento svincolato ambiguo/duplicato, statistiche non aggiornate.");
        return;
      }
      const freePlayer = matches[0];
      const partiteFree = indexes.partiteVoto >= 0 ? num(cells[indexes.partiteVoto]) : null;
      if (partiteFree === null || !Number.isInteger(partiteFree) || partiteFree < 0 || partiteFree > 38) {
        freeWarnings.push(freePlayer.name + ": Pv non valido, statistiche svincolato non aggiornate.");
        return;
      }
      const freeRow = { player_id: freePlayer.id, partite_voto: partiteFree };
      let freeValid = true;
      const freeFields = [
        ["source_player_id", indexes.sourceId, 0, 100000000],
        ["media_voto", indexes.mediaVoto, 3, 10],
        ["fantamedia", indexes.fantamedia, 3, 12],
        ["goals_for", indexes.goalsFor, 0, 100],
        ["goals_against", indexes.goalsAgainst, 0, 100],
        ["penalties_saved", indexes.penaltiesSaved, 0, 100],
        ["penalties_taken", indexes.penaltiesTaken, 0, 100],
        ["penalties_scored", indexes.penaltiesScored, 0, 100],
        ["penalties_missed", indexes.penaltiesMissed, 0, 100],
        ["assists", indexes.assists, 0, 100],
        ["yellow_cards", indexes.yellow, 0, 100],
        ["red_cards", indexes.red, 0, 100],
        ["own_goals", indexes.ownGoals, 0, 100]
      ];
      freeFields.forEach(([field, index, min, max]) => {
        if (index < 0 || !freeValid) return;
        let value = num(cells[index]);
        if (partiteFree === 0 && (field === "fantamedia" || field === "media_voto")) value = null;
        if (value === null) {
          if (partiteFree > 0 && (field === "fantamedia" || field === "media_voto")) freeValid = false;
          else if (field === "fantamedia" || field === "media_voto") freeRow[field] = null;
          return;
        }
        const integerField = field !== "fantamedia" && field !== "media_voto";
        if (!Number.isFinite(value) || value < min || value > max ||
            (integerField && !Number.isInteger(value))) { freeValid = false; return; }
        freeRow[field] = value;
      });
      if (freeValid && freeRow.penalties_taken !== undefined &&
          freeRow.penalties_scored !== undefined && freeRow.penalties_missed !== undefined &&
          freeRow.penalties_taken !== freeRow.penalties_scored + freeRow.penalties_missed) {
        freeValid = false;
      }
      if (!freeValid) {
        freeWarnings.push(freePlayer.name + ": statistiche non valide, svincolato non aggiornato.");
        return;
      }
      seenFree.add(freePlayer.id);
      freeRows.push(freeRow);
      return;
    }
    const key = tradePlayerKey(player.name);
    if (seen.has(key)) { errors.push("Riga " + rowNumber + ": duplicato " + player.name + "."); return; }
    const factor = factorByKey.get(key);
    if (!factor) { errors.push("Riga " + rowNumber + ": fattori base assenti per " + player.name + "; aggiorna prima i fattori."); return; }
    if (options.allSerieA) {
      const role = indexes.role >= 0 ? String(cells[indexes.role] ?? "").trim().toUpperCase() : "";
      const club = indexes.club >= 0 ? String(cells[indexes.club] ?? "").trim() : "";
      if (role !== player.role || normalizeKey(club) !== normalizeKey(factor.club)) {
        errors.push("Riga " + rowNumber + " (" + player.name + "): ruolo/club non coerenti (" +
          role + "/" + club + " contro " + player.role + "/" + factor.club + ").");
        return;
      }
    }
    seen.add(key);
    const row = { player_key: key, roster_name: player.name };
    const partite = indexes.partiteVoto >= 0 ? num(cells[indexes.partiteVoto]) : null;
    if (options.allSerieA && (partite === null || !Number.isInteger(partite) || partite < 0 || partite > 38)) {
      errors.push("Riga " + rowNumber + " (" + player.name + "): Pv non valido.");
      return;
    }
    const fields = [
      ["fantamedia", indexes.fantamedia, 3, 12],
      ["media_voto", indexes.mediaVoto, 3, 10],
      ["partite_voto", indexes.partiteVoto, 0, 38],
      ["current_quotation", indexes.quotation, 0, 1000],
      ["fvm", indexes.fvm, 0, 1000]
    ];
    let metrics = 0;
    fields.forEach(([field, index, min, max]) => {
      if (index < 0) return;
      let value = num(cells[index]);
      /* Pv=0: Fm/Mv=0 nel file sono assenza di voto, non medie reali. */
      if (partite === 0 && (field === "fantamedia" || field === "media_voto")) value = null;
      if (value === null) {
        if (options.allSerieA && partite > 0 &&
            (field === "fantamedia" || field === "media_voto")) {
          errors.push("Riga " + rowNumber + " (" + player.name + "): " + field + " assente con Pv>0.");
        }
        if (field === "fantamedia" || field === "media_voto" || field === "partite_voto") {
          row[field] = null; metrics++;
        }
        return;
      }
      if (!Number.isFinite(value) || value < min || value > max) {
        errors.push("Riga " + rowNumber + " (" + player.name + "): " + field + " non valido.");
        return;
      }
      row[field] = field === "partite_voto" ? Math.round(value) : value;
      metrics++;
    });
    if (!metrics) { errors.push("Riga " + rowNumber + " (" + player.name + "): nessuna metrica presente."); return; }
    rows.push(row);
  });
  if (options.allSerieA && rows.length !== state.rosterPlayers.length) {
    const missing = state.rosterPlayers.filter((pl) => !seen.has(tradePlayerKey(pl.name)))
      .map((pl) => pl.name);
    errors.push("Copertura rose incompleta: " + rows.length + "/" + state.rosterPlayers.length +
      (missing.length ? "; mancanti: " + missing.slice(0, 20).join(", ") : "") + ".");
  }
  if (options.allSerieA && freeRows.length < state.players.length) {
    const updatedIds = new Set(freeRows.map((row) => row.player_id));
    const missingFree = state.players.filter((player) => !updatedIds.has(player.id));
    if (missingFree.length) {
      freeWarnings.push("Svincolati senza statistiche aggiornate: " + missingFree.length + "/" +
        state.players.length + " (" + missingFree.slice(0, 12).map((player) => player.name).join(", ") +
        (missingFree.length > 12 ? ", …" : "") + ").");
    }
  }
  return { rows, freeRows, freeWarnings, errors };
}
function parseAssistedFantasyStatsCsv(text) {
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)
    .filter((line) => line.trim() !== "");
  if (!lines.length) return { rows: [], errors: ["File CSV vuoto."] };
  const delimiter = lines[0].includes(";") ? ";" : ",";
  const split = (line) => {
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
  return parseAssistedFantasyStatsTable(lines.map(split));
}
async function parseAssistedFantasyStatsFile(file) {
  if (/\.xlsx$/i.test(file.name)) {
    if (!window.XLSX) throw new Error("Lettore Excel non caricato: ricarica la pagina e riprova.");
    const workbook = window.XLSX.read(await file.arrayBuffer(), { type: "array" });
    const sheetName = workbook.SheetNames.includes("Tutti") ? "Tutti" : workbook.SheetNames[0];
    if (!sheetName) throw new Error("File Excel senza fogli.");
    const table = window.XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1, defval: null, raw: true
    });
    return parseAssistedFantasyStatsTable(table, { allSerieA: true });
  }
  return parseAssistedFantasyStatsCsv(await file.text());
}
async function handleAssistedFantasyStatsImport(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = "";
  if (!file || !isSuperAdmin()) return;
  const report = $("#fantasy-stats-report");
  report.hidden = false; report.className = "alert";
  report.textContent = "Lettura file statistiche assistite…";
  try {
    const { rows, freeRows = [], freeWarnings = [], errors } = await parseAssistedFantasyStatsFile(file);
    if (errors.length) {
      report.className = "alert alert-error";
      report.innerHTML = "<strong>Import annullato, nulla modificato:</strong><br>" +
        errors.slice(0, 30).map(escapeHtml).join("<br>") +
        (errors.length > 30 ? "<br>…altri " + (errors.length - 30) + " errori." : "");
      return;
    }
    const sourceUrl = ($("#fantasy-stats-source")?.value || "").trim();
    const fantasyCount = rows.filter((row) => row.fantamedia !== null &&
      row.fantamedia !== undefined).length;
    const ok = await confirmDialog("Importare statistiche assistite?",
      "Aggiorni fantamedia/media voto di " + rows.length + " giocatori in rosa (" +
      fantasyCount + " con fantamedia) e statistiche Comparatore di " + freeRows.length +
      " svincolati abbinati nome+ruolo+club; Pv=0 senza media inventata; ultimo stato, nessuna cronologia. " +
      (freeWarnings.length ? "Avvisi svincolati: " + freeWarnings.slice(0, 3).join(" ") + " " : "") +
      "Usa solo dati che hai il diritto di utilizzare: Fantacalcio.it vieta scraping, copia e archiviazione automatica, quindi il portale non li importa da solo.",
      "Importa statistiche");
    if (!ok) {
      report.className = "alert alert-warning";
      report.textContent = "Import annullato: dati attuali invariati.";
      return;
    }
    const sourceName = /\.xlsx$/i.test(file.name)
      ? "File statistiche fornito da ste da Fantacalcio.it"
      : "Import assistito Super Admin";
    setLoading(true, "Import statistiche assistite…");
    const { data, error } = await sb.rpc("import_assisted_stats", {
      p_roster: rows,
      p_free_agents: freeRows,
      p_source_name: sourceName,
      p_source_url: sourceUrl
    });
    if (error) throw error;
    const rosterUpdated = data && data.roster_updated !== undefined ? data.roster_updated : rows.length;
    const freeUpdated = data && data.free_agents_updated !== undefined ? data.free_agents_updated : freeRows.length;
    report.className = freeWarnings.length ? "alert alert-warning" : "alert alert-success";
    report.innerHTML = "<strong>Statistiche assistite aggiornate:</strong> " + escapeHtml(rosterUpdated) +
      " giocatori in rosa (" + fantasyCount + " con fantamedia) e " + escapeHtml(freeUpdated) +
      " svincolati per il Comparatore." +
      (freeWarnings.length ? "<br>" + freeWarnings.slice(0, 12).map(escapeHtml).join("<br>") : "");
    toast("Statistiche aggiornate: " + rosterUpdated + " in rosa, " + freeUpdated + " svincolati.", "success");
    await loadAll();
  } catch (error) {
    report.className = "alert alert-error";
    report.textContent = friendlyError(error, "Import statistiche assistite non riuscito.");
  } finally { setLoading(false); }
}
async function handleTradeFactorsSync() {
  const btn = $("#trade-sync-button");
  if (btn) { btn.disabled = true; btn.textContent = "Aggiornamento fattori…"; }
  try {
    const { data, error } = await sb.functions.invoke("trade-factors-sync", { body: {} });
    if (error) {
      let message = error.message || "Aggiornamento fattori non riuscito.";
      try {
        if (error.context && typeof error.context.json === "function") {
          const payload = await error.context.json();
          if (payload && payload.error) message = payload.error;
        }
      } catch (_) { /* messaggio originale */ }
      throw new Error(message);
    }
    if (data && data.error) throw new Error(data.error);
    toast("Fattori aggiornati: " + (data.updated || 0) + " giocatori (statistiche + calendario).", "success");
    await loadAll();
  } catch (error) { toast(friendlyError(error, "Aggiornamento fattori non riuscito."), "error"); }
  finally {
    if (btn) { btn.disabled = false; btn.textContent = "Aggiorna fattori (statistiche + calendario)"; }
  }
}

window.FantaTradeEvaluator = {
  evaluate: evaluateTrade,
  parseRosterCsv,
  summaryText: tradeSummaryText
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
    const result = await callAdminTeams({ action: "create_team", team_name: teamName });
    $("#team-form").reset();
    await confirmDialog("Squadra creata",
      "Username: " + teamName + " · Password numerica: " + result.generated_password + " · Comunicala alla squadra: non potra essere recuperata, solo reimpostata.",
      "Ho copiato");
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
        "Lo username diventera il nuovo nome esatto della squadra. La password numerica personale restera invariata.", profile.team_name);
      if (!newName || !newName.trim() || newName.trim() === profile.team_name) return;
      setLoading(true, "Rinomina squadra…");
      await callAdminTeams({ action: "update_team", profile_id: profileId, team_name: newName.trim() });
      toast("Squadra rinominata in " + newName.trim() + ".", "success");
    } else if (action === "reset-team-password") {
      const ok = await confirmDialog("Reimpostare la password?",
        "Verra generata una nuova password numerica di 6 cifre per " + profile.team_name + ". La vecchia password non funzionera piu.",
        "Reimposta password");
      if (!ok) return;
      setLoading(true, "Reset password…");
      const result = await callAdminTeams({ action: "reset_password", profile_id: profileId });
      await confirmDialog("Nuova password",
        "Username: " + profile.team_name + " · Password numerica: " + result.generated_password + " · Comunicala alla squadra: non potra essere recuperata, solo reimpostata.",
        "Ho copiato");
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

/* ---------- Aste indipendenti ---------- */
function auctionServerNow() { return Date.now() + state.auctionServerOffsetMs; }
function auctionParticipants(auctionId) {
  return state.auctionParticipants.filter((p) => p.auction_id === auctionId && p.status !== 'removed')
    .sort((a, b) => a.team_name.localeCompare(b.team_name, "it"));
}
function auctionMyParticipant(auctionId) {
  return state.profile ? state.auctionParticipants.find((p) =>
    p.auction_id === auctionId && p.profile_id === state.profile.id) || null : null;
}
function auctionPresenceFor(auctionId, profileId) {
  return state.auctionPresence.find((p) =>
    p.auction_id === auctionId && p.profile_id === profileId) || null;
}
function auctionParticipantPresence(auction, participant) {
  if (participant.status === "left") return { key: "left", label: "Ha lasciato" };
  if (participant.status === "excluded") return { key: "excluded", label: "Esclusa dal SUPER ADMIN" };
  if (participant.status === "removed") return { key: "removed", label: "Interesse rimosso" };
  if (!participant.joined_at) return { key: "absent", label: "Assente" };
  const presence = auctionPresenceFor(auction.id, participant.profile_id);
  const lastSeen = presence ? new Date(presence.last_seen_at).getTime() : 0;
  if (auctionServerNow() - lastSeen <= 12000) return { key: "present", label: "Presente" };
  return { key: "disconnected", label: "Disconnessa" };
}
function auctionStatusLabel(auction) {
  if (auction.status === "scheduled") return auction.is_recovery
    ? "Recupero programmato" : auction.scheduling_mode === "automatic"
      ? "Programmata automaticamente" : auction.scheduling_mode === "proposed"
        ? "Data proposta da una società" : "Programmata";
  if (auction.status === "waiting") return auction.is_recovery
    ? "Recupero / in attesa delle società coinvolte"
    : "Rimandata / in attesa delle società coinvolte";
  if (auction.status === "live") return "In corso";
  if (auction.status === "paused") return auction.pause_reason === "disconnect"
    ? "Sospesa per disconnessione" : "Sospesa dal SUPER ADMIN";
  if (auction.status === "awaiting_validation") return "Conclusa, in attesa di validazione";
  if (auction.status === "validated") return auction.outcome === "unsold" ? "Finita: invenduta" : "Finita e validata";
  return "Asta";
}
function auctionPlayerHtml(auction) {
  return '<span class="role-badge role-badge-small role-' + escapeHtml(auction.player_role) + '">' +
    escapeHtml(auction.player_role) + '</span> <strong>' + escapeHtml(auction.player_name) + '</strong>' +
    '<span class="muted"> · ' + escapeHtml(ROLE_NAMES[auction.player_role] || auction.player_role) +
    ' · ' + escapeHtml(auction.player_team) +
    (auction.player_quotation !== null && auction.player_quotation !== undefined
      ? ' · Quotazione ' + escapeHtml(formatQuotation(auction.player_quotation)) : '') + '</span>';
}
function auctionParticipantsHtml(auction, detailed) {
  const participants = auctionParticipants(auction.id);
  if (!participants.length) return '<span class="muted">Nessun partecipante.</span>';
  return participants.map((participant) => {
    const presence = auctionParticipantPresence(auction, participant);
    const mine = state.profile && participant.profile_id === state.profile.id;
    return '<span class="chip auction-participant-chip is-' + presence.key + (mine ? ' is-mine' : '') + '">' +
      escapeHtml(participant.team_name) + (mine ? ' (tu)' : '') +
      (detailed ? ' · ' + escapeHtml(presence.label) : '') + '</span>';
  }).join('');
}
function auctionCardHtml(auction) {
  const mine = auctionMyParticipant(auction.id);
  const canEnter = isSuperAdmin() || (mine && mine.status === 'active');
  const counts = myPurchaseCounts();
  const slotsFull = !isSuperAdmin() && purchaseSlotsFull(counts);
  const canJoin = !isSuperAdmin() && (!mine || mine.status === 'removed') &&
    ['scheduled','waiting'].includes(auction.status) && !auction.started_at;
  const started = ['live','paused','awaiting_validation'].includes(auction.status) || auction.started_at;
  const result = auction.status === 'validated'
    ? (auction.outcome === 'unsold'
      ? '<p class="auction-result">Invenduta</p>'
      : '<p class="auction-result">Acquisto tramite asta · ' +
        escapeHtml(auction.winner_team_name || '—') +
        ' · ' + escapeHtml(auction.final_price) + ' crediti</p>')
    : auction.current_bid
      ? '<p class="auction-result">Offerta: ' + escapeHtml(auction.current_bid) + ' crediti · ' +
        escapeHtml(auction.leader_team_name || '—') + '</p>'
      : '<p class="muted">Nessuna offerta ancora.</p>';
  return '<article class="card auction-card status-' + escapeHtml(auction.status) + '">' +
    '<div class="auction-card-main"><p class="eyebrow">' + escapeHtml(auctionStatusLabel(auction)) + '</p>' +
    '<h3>' + auctionPlayerHtml(auction) + '</h3>' +
    '<p>' + (auction.is_recovery ? 'Recupero: ' : 'Programmata: ') +
    '<strong>' + escapeHtml(formatAuctionDateTime(auction.scheduled_at)) + '</strong>' +
    (auction.scheduling_mode === 'automatic' ? ' · <span class="status-pill">Automatica</span>' : '') +
    (auction.is_recovery ? ' · <span class="status-pill">Recupero</span>' : '') +
    (auction.scheduling_mode === 'manual' && auction.status !== 'validated' ? ' · <span class="status-pill">Manuale</span>' : '') +
    (auction.scheduling_mode === 'proposed' ? ' · <span class="status-pill">Data proposta</span>' : '') +
    (auctionProposerText(auction) ? '<br><small>' + escapeHtml(auctionProposerText(auction)) + '</small>' : '') +
    '</p>' + result + '<div class="chip-list">' + auctionParticipantsHtml(auction, false) + '</div>' +
    (canJoin && slotsFull ? '<p class="form-hint purchase-limit-inline"><strong>' +
      escapeHtml(purchaseLimitBlockMessage(counts)) + '</strong></p>' :
      canJoin ? '<p class="form-hint">Puoi aggiungerti finché l’asta non viene avviata.</p>' : '') +
    (!canEnter && !canJoin && started ? '<p class="form-hint"><strong>Asta iniziata: non è più possibile aggiungersi.</strong></p>' : '') +
    auctionProposalHtml(auction.player_id, "card") +
    '</div><div class="button-row">' +
    (canJoin ? '<button class="btn btn-primary" type="button" data-auction-action="join" data-auction-id="' +
      escapeHtml(auction.id) + '" ' + (state.auctionBusy || !marketOpen() || slotsFull ? 'disabled' : '') +
      '>' + (slotsFull ? 'Limite acquisti: partecipazione bloccata' :
        'Manifestare interesse e partecipare') + '</button>' : '') +
    '<button class="btn ' + (canEnter ? 'btn-primary' : 'btn-secondary') + '" type="button" ' +
    'data-auction-action="open" data-auction-id="' + escapeHtml(auction.id) + '">' +
    (canEnter ? 'Entra nella sala' : 'Vedi riepilogo') + '</button></div></article>';
}
function renderAuctionScheduleForm() {
  const card = $('#auction-admin-card');
  if (!card) return;
  card.hidden = !isSuperAdmin();
  if (!isSuperAdmin()) return;
  const openPlayerIds = new Set(state.auctions
    .filter((a) => ['scheduled','waiting','live','paused','awaiting_validation'].includes(a.status))
    .map((a) => a.player_id));
  const eligible = rankedPlayers()
    .map((r) => {
      const eligibleTeams = interestsForPlayer(r.player.id)
        .map((interest) => profileById(interest.admin_id))
        .filter((profile) => profile && profile.active && profile.role === 'admin' &&
          !purchaseSlotsFull(purchaseCountsFor(profile.id)));
      return { ...r, eligibleTeams,
        eligibleTeamNames: eligibleTeams.map((profile) => profile.team_name)
          .sort((a, b) => a.localeCompare(b, 'it')) };
    })
    .filter((r) => r.count >= 2 && r.eligibleTeams.length >= 2 &&
      !openPlayerIds.has(r.player.id));
  const signature = eligible.map((r) => r.player.id + ':' + r.count + ':' +
    r.eligibleTeams.length).join('|');
  const select = $('#auction-player-select');
  if (signature !== state.auctionScheduleSignature) {
    const previous = select.value;
    select.innerHTML = eligible.length
      ? eligible.map((r) => '<option value="' + escapeHtml(r.player.id) + '">' +
          escapeHtml(r.player.name) + ' (' + escapeHtml(r.player.role) + ', ' +
          escapeHtml(r.player.team) + ') · ' + r.count + ' interessi · ' +
          r.eligibleTeams.length + ' con posto libero</option>').join('')
      : '<option value="">Nessun giocatore con almeno due società con posto acquisti libero</option>';
    if (eligible.some((r) => r.player.id === previous)) select.value = previous;
    state.auctionScheduleSignature = signature;
  }
  const chosen = eligible.find((r) => r.player.id === select.value);
  $('#auction-participants-preview').textContent = chosen
    ? 'Partecipanti iniziali con posto acquisti libero: ' +
      chosen.eligibleTeamNames.join(', ') +
      '. Le società senza posti liberi non vengono aggiunte. Altre società potranno aggiungersi manifestando interesse fino all’avvio; dopo l’avvio l’elenco sarà bloccato. ' +
      autoAuctionStatusText(chosen.player) + ' Programmazione manuale consentita solo nei giorni senza Serie A 21:00–22:50, slot ogni 10 minuti e senza conflitti.'
    : 'Servono almeno due società interessate con un posto acquisti libero. Con un solo interesse vale l’acquisto diretto a 1 credito dal 01/01/2027 (interessi di dicembre) o dopo 2 giorni da quando l’interesse è diventato unico.';
  const submit = $('#auction-schedule-form button[type="submit"]');
  if (submit) submit.disabled = !chosen || state.auctionBusy;
}
function auctionTimerText(auction) {
  if (auction.status === 'paused') {
    return Math.ceil((auction.paused_remaining_ms || 0) / 1000) + 's (fermo)';
  }
  if (auction.status !== 'live' || !auction.bid_deadline_at) return '—';
  const remaining = Math.max(0, new Date(auction.bid_deadline_at).getTime() - auctionServerNow());
  return Math.ceil(remaining / 1000) + 's';
}
function auctionRoomHtml(auction) {
  const mine = auctionMyParticipant(auction.id);
  const isParticipant = Boolean(mine);
  const canAct = isSuperAdmin() || (mine && mine.status === 'active');
  const detailed = isSuperAdmin() || isParticipant;
  const participants = auctionParticipants(auction.id);
  const active = participants.filter((p) => p.status === 'active');
  const present = active.filter((p) =>
    auctionParticipantPresence(auction, p).key === 'present');
  const disconnected = active.filter((p) =>
    auctionParticipantPresence(auction, p).key === 'disconnected');
  const isLeader = state.profile && auction.leader_profile_id === state.profile.id;
  const minimum = auction.current_bid ? auction.current_bid + 1 : 1;
  const bids = state.auctionBids.filter((b) => b.auction_id === auction.id).slice(0, 12);
  const events = state.auctionEvents.filter((e) => e.auction_id === auction.id).slice(0, 8);
  let banner = '';
  if (['scheduled','waiting'].includes(auction.status) && active.length < 2) {
    banner = '<div class="alert alert-warning"><strong>Asta in sospeso.</strong> ' +
      'Servono almeno due società partecipanti attive per avviarla. ' +
      'Altre società possono aggiungersi manifestando interesse prima dell’avvio.</div>';
  } else if (auction.status === 'waiting') {
    banner = '<div class="alert alert-warning"><strong>Rimandata / in attesa.</strong> ' +
      'Presenti ' + present.length + ' su ' + active.length +
      '. Se non viene avviata entro le 23:59 di oggi, il sistema la sposterà in Recupero nella prima sessione utile; il SUPER ADMIN può intervenire prima.</div>';
  } else if (auction.status === 'paused' && auction.pause_reason === 'disconnect') {
    banner = '<div class="alert alert-warning"><strong>Asta sospesa per disconnessione.</strong> ' +
      (disconnected.length ? 'Disconnesse: ' + escapeHtml(disconnected.map((p) => p.team_name).join(', ')) + '. ' : '') +
      'Il timer è fermo e ripartirà dal tempo rimasto.</div>';
  } else if (auction.status === 'paused') {
    banner = '<div class="alert alert-warning"><strong>Asta sospesa dal SUPER ADMIN.</strong> Il timer è fermo.</div>';
  } else if (auction.status === 'awaiting_validation') {
    banner = '<div class="alert alert-success"><strong>Conclusa, in attesa di validazione.</strong> ' +
      (auction.leader_team_name
        ? escapeHtml(auction.leader_team_name) + ' · ' + escapeHtml(auction.current_bid) + ' crediti.'
        : 'Nessuna offerta: invenduta.') + '</div>';
  }
  const counts = myPurchaseCounts();
  const slotsFull = !isSuperAdmin() && purchaseSlotsFull(counts);
  const canJoin = !isSuperAdmin() && (!mine || mine.status === 'removed') &&
    ['scheduled','waiting'].includes(auction.status) && !auction.started_at;
  const started = ['live','paused','awaiting_validation'].includes(auction.status) || auction.started_at;
  let controls = '';
  if (canJoin) {
    controls = '<div class="alert"><strong>Non sei ancora tra le società partecipanti.</strong> ' +
      (slotsFull ? escapeHtml(purchaseLimitBlockMessage(counts)) :
        'Puoi aggiungerti manifestando interesse finché l’asta non viene avviata.') + '</div>' +
      '<div class="button-row"><button class="btn btn-primary" type="button" data-auction-action="join" data-auction-id="' +
      auction.id + '" ' + (state.auctionBusy || !marketOpen() || slotsFull ? 'disabled' : '') +
      '>' + (slotsFull ? 'Limite acquisti: partecipazione bloccata' :
        'Manifestare interesse e partecipare') + '</button></div>' +
      (!marketOpen() ? '<p class="form-hint">Mercato chiuso: non è possibile manifestare un nuovo interesse.</p>' : '');
  } else if (!canAct) {
    controls = '<div class="alert">' + (started
      ? '<strong>Asta iniziata: non è più possibile aggiungersi.</strong> '
      : '') + 'Puoi vedere calendario e risultato, ma solo le società partecipanti possono entrare e agire nella sala.</div>';
  } else if (['scheduled','waiting'].includes(auction.status)) {
    const due = auctionServerNow() >= new Date(auction.scheduled_at).getTime();
    const allPresent = active.length >= 2 && present.length === active.length;
    controls = '<div class="button-row">' +
      '<button class="btn btn-primary" type="button" data-auction-action="start" data-auction-id="' + auction.id + '" ' +
      (active.length < 2 || (!isSuperAdmin() && (!due || !allPresent)) || state.auctionBusy ? 'disabled' : '') + '>' +
      (isSuperAdmin() ? 'Avvia asta (SUPER ADMIN)' : 'Attiva asta') + '</button>' +
      (mine && mine.status === 'active'
        ? '<button class="btn btn-danger" type="button" data-auction-action="leave" data-auction-id="' + auction.id + '">Lascia giocatore</button>' : '') +
      '</div>' +
      (!isSuperAdmin() && !due ? '<p class="form-hint">Le società potranno attivarla all’orario programmato, se saranno presenti tutte.</p>' : '') +
      (active.length < 2 ? '<p class="form-hint">Avvio bloccato finché non ci saranno almeno due società partecipanti attive.</p>' : '') +
      (!isSuperAdmin() && due && !allPresent ? '<p class="form-hint">Mancano ancora società coinvolte.</p>' : '');
  } else if (['live','paused'].includes(auction.status)) {
    if (mine && mine.status === 'active') {
      const bidDisabled = auction.status !== 'live' || isLeader || state.auctionBusy || slotsFull;
      controls = '<div class="auction-bid-controls">' +
        (auction.current_bid
          ? '<button class="btn btn-primary" type="button" data-auction-action="bid-plus" data-amount="' + (auction.current_bid + 1) + '" data-auction-id="' + auction.id + '" ' + (bidDisabled ? 'disabled' : '') + '>Rilancia +1 (' + (auction.current_bid + 1) + ')</button>' +
            '<button class="btn btn-primary" type="button" data-auction-action="bid-plus" data-amount="' + (auction.current_bid + 10) + '" data-auction-id="' + auction.id + '" ' + (bidDisabled ? 'disabled' : '') + '>Rilancia +10 (' + (auction.current_bid + 10) + ')</button>'
          : '<button class="btn btn-primary" type="button" data-auction-action="bid-plus" data-amount="1" data-auction-id="' + auction.id + '" ' + (bidDisabled ? 'disabled' : '') + '>Offri 1 credito</button>') +
        '<div class="auction-custom-bid"><label for="auction-custom-amount">Offerta personalizzata (totale)</label>' +
        '<div class="auction-custom-row"><input id="auction-custom-amount" type="number" min="' + minimum + '" step="1" inputmode="numeric" placeholder="Minimo ' + minimum + '">' +
        '<button class="btn btn-secondary" type="button" data-auction-action="bid-custom" data-auction-id="' + auction.id + '" ' + (bidDisabled ? 'disabled' : '') + '>Offri totale</button></div>' +
        '<p class="form-hint">Inserisci l’importo totale, non il solo aumento.</p></div>' +
        '<button class="btn btn-danger" type="button" data-auction-action="leave" data-auction-id="' + auction.id + '" ' +
        (isLeader || state.auctionBusy ? 'disabled' : '') + '>Lascia giocatore</button>' +
        (isLeader ? '<p class="form-hint">Sei in testa: questo posto è riservato (' +
          escapeHtml(purchaseCountsText(counts)) + '). Non puoi rilanciare contro te stesso né lasciare il giocatore.</p>' : '') +
        (!isLeader && slotsFull ? '<p class="form-hint purchase-limit-inline"><strong>' +
          escapeHtml(purchaseLimitBlockMessage(counts)) + '</strong></p>' : '') +
        (!isLeader && !slotsFull && counts.remaining === 1
          ? '<p class="form-hint"><strong>Ultimo posto disponibile:</strong> se fai un’offerta e vai in testa, prima dovrai confermare un avviso grande sul limite ' +
            counts.limit + '/' + counts.limit + '.</p>' : '') +
        '</div>';
    } else if (isSuperAdmin()) {
      controls = '<p class="muted">Controlli SUPER ADMIN qui sotto.</p>';
    }
  }
  let adminControls = '';
  if (isSuperAdmin() && auction.status !== 'validated') {
    adminControls = '<div class="auction-admin-controls"><h3>Controlli SUPER ADMIN</h3>' +
      '<div class="button-row">' +
      (auction.status === 'live' ? '<button class="btn btn-secondary" type="button" data-auction-action="admin-pause" data-auction-id="' + auction.id + '">Sospendi</button>' : '') +
      (auction.status === 'paused' ? '<button class="btn btn-primary" type="button" data-auction-action="admin-resume" data-auction-id="' + auction.id + '">Riprendi ora</button>' : '') +
      (auction.status === 'awaiting_validation'
        ? '<button class="btn btn-primary" type="button" data-auction-action="admin-validate" data-auction-id="' + auction.id + '" ' + (auction.leader_profile_id && !auction.release_roster_player_id ? 'disabled title="In attesa dello svincolo della società vincente"' : '') + '>Valida risultato</button>' +
          (auction.leader_profile_id && !auction.release_roster_player_id ? '<p class="form-hint"><strong>Validazione bloccata:</strong> la società vincente deve scegliere lo svincolo stesso ruolo in Acquisti.</p>' : releaseSummaryHtml(auction)) +
          '<button class="btn btn-danger" type="button" data-auction-action="admin-reject" data-auction-id="' + auction.id + '">Non validare</button>' : '') +
      '<button class="btn btn-danger" type="button" data-auction-action="admin-cancel" data-auction-id="' + auction.id + '">Annulla asta</button>' +
      '</div>' +
      (['scheduled','waiting','awaiting_validation'].includes(auction.status)
        ? '<div class="auction-admin-date"><label for="auction-admin-datetime">' +
          (auction.status === 'awaiting_validation' ? 'Data e ora per ripeterla' : 'Nuova data e ora') +
          '</label><p class="form-hint">Solo nei giorni senza Serie A, fascia 21:00–22:50 ogni 10 minuti, senza conflitti.</p><div class="auction-custom-row"><input id="auction-admin-datetime" type="datetime-local">' +
          (['scheduled','waiting'].includes(auction.status)
            ? '<button class="btn btn-secondary" type="button" data-auction-action="admin-reschedule" data-auction-id="' + auction.id + '">Riprogramma</button>' : '') +
          (auction.status === 'awaiting_validation'
            ? '<button class="btn btn-secondary" type="button" data-auction-action="admin-repeat" data-auction-id="' + auction.id + '">Ripeti asta</button>' : '') +
          '</div></div>' : '') +
      '</div>';
  }
  const participantRows = participants.map((participant) => {
    const presence = auctionParticipantPresence(auction, participant);
    const exclude = isSuperAdmin() && participant.status === 'active' &&
      auction.leader_profile_id !== participant.profile_id &&
      !['awaiting_validation','validated'].includes(auction.status)
      ? '<button class="btn btn-danger btn-small" type="button" data-auction-action="admin-exclude" data-auction-id="' + auction.id +
        '" data-profile-id="' + participant.profile_id + '">Escludi</button>' : '';
    return '<div class="auction-participant-row"><span><strong>' + escapeHtml(participant.team_name) + '</strong>' +
      (detailed ? '<small>' + escapeHtml(presence.label) + '</small>' : '') + '</span>' + exclude + '</div>';
  }).join('');
  return '<article class="card auction-room status-' + escapeHtml(auction.status) + '">' +
    '<div class="auction-room-heading"><div><p class="eyebrow">Sala asta · ' + escapeHtml(auctionStatusLabel(auction)) + '</p>' +
    '<h3>' + auctionPlayerHtml(auction) + '</h3><p>Programmata: <strong>' + escapeHtml(formatAuctionDateTime(auction.scheduled_at)) + '</strong>' +
    (auctionProposerText(auction) ? '<br><small>' + escapeHtml(auctionProposerText(auction)) + '</small>' : '') +
    '</p></div>' +
    '<div class="auction-timer" aria-live="polite"><span>Timer</span><strong id="auction-timer-value">' + escapeHtml(auctionTimerText(auction)) + '</strong></div></div>' +
    banner +
    '<div class="auction-current"><span>Offerta corrente</span><strong>' +
      (auction.current_bid ? escapeHtml(auction.current_bid) + ' crediti' : 'Nessuna offerta') + '</strong>' +
      '<small>' + (auction.leader_team_name ? 'In testa: ' + escapeHtml(auction.leader_team_name) : 'Prima offerta: 1 credito') + '</small></div>' +
    controls + auctionProposalHtml(auction.player_id, "room") + adminControls +
    '<div class="auction-room-grid"><section><h3>Società partecipanti</h3><div class="auction-participants">' + participantRows + '</div></section>' +
    '<section><h3>Storico offerte</h3>' +
      (detailed
        ? (bids.length ? '<ol class="auction-bids">' + bids.map((bid) =>
            '<li><strong>' + escapeHtml(bid.amount) + ' crediti</strong> · ' + escapeHtml(bid.team_name) +
            '<small>' + escapeHtml(formatDate(bid.created_at)) + '</small></li>').join('') + '</ol>'
          : '<p class="muted">Nessuna offerta registrata.</p>')
        : '<p class="muted">Lo storico dettagliato è visibile solo nella sala.</p>') +
    '</section></div>' +
    (detailed && events.length
      ? '<details class="auction-events"><summary>Registro essenziale asta</summary><ul>' +
        events.map((event) => '<li>' + escapeHtml(formatDate(event.created_at)) + ' · ' +
          escapeHtml(event.actor_team_name || 'Sistema') + ' · ' +
          escapeHtml(String(event.action).replaceAll('_', ' ')) + '</li>').join('') + '</ul></details>'
      : '') +
    '</article>';
}
function directPurchaseCardHtml(purchase) {
  const player = state.players.find((row) => row.id === purchase.player_id) || {
    name: purchase.player_name, role: purchase.player_role, team: purchase.player_team,
    quotation: purchase.player_quotation
  };
  return '<article class="card auction-card direct-purchase-card">' +
    '<div class="auction-card-main"><p class="eyebrow">Acquisto diretto</p>' +
    '<h3><span class="role-badge role-badge-small role-' + escapeHtml(player.role) + '">' +
    escapeHtml(player.role) + '</span> <strong>' + escapeHtml(player.name) + '</strong>' +
    '<span class="muted"> · ' + escapeHtml(ROLE_NAMES[player.role] || player.role) +
    ' · ' + escapeHtml(player.team) + '</span></h3>' +
    '<p>Acquistato il <strong>' + escapeHtml(formatDate(purchase.purchased_at)) + '</strong></p>' +
    '<p class="auction-result">Acquisto diretto · ' + escapeHtml(purchase.team_name) +
    ' · 1 credito</p>' + releaseSummaryHtml(purchase) + '</div>' +
    (isSuperAdmin()
      ? '<div class="button-row"><button class="btn btn-danger" type="button" data-action="revoke-direct-purchase" data-purchase-id="' +
        escapeHtml(purchase.id) + '" ' + (state.auctionBusy ? 'disabled' : '') +
        '>Revoca acquisto diretto</button></div>'
      : '') + '</article>';
}
function directWaitingCardHtml(player) {
  const info = directPurchaseInfo(player);
  const team = info.soleProfileId ? teamNameById(info.soleProfileId) : 'Società interessata';
  return '<article class="card auction-card direct-waiting-card">' +
    '<div class="auction-card-main"><p class="eyebrow">Singolo interesse</p>' +
    '<h3><span class="role-badge role-badge-small role-' + escapeHtml(player.role) + '">' +
    escapeHtml(player.role) + '</span> <strong>' + escapeHtml(player.name) + '</strong>' +
    '<span class="muted"> · ' + escapeHtml(ROLE_NAMES[player.role] || player.role) +
    ' · ' + escapeHtml(player.team) + ' · Quotazione ' +
    escapeHtml(formatQuotation(player.quotation)) + '</span></h3>' +
    '<p>Società interessata: <strong>' + escapeHtml(team) + (info.mine ? ' (tu)' : '') + '</strong></p>' +
    marketStatusHtml(player) +
    (isSuperAdmin() && !info.mine
      ? '<p class="form-hint">Vista SUPER ADMIN: l’acquisto diretto può essere confermato solo dalla società interessata.</p>'
      : '') + '</div></article>';
}
function renderDirectPurchases(selectedProfile) {
  const list = $('#direct-opportunities');
  if (!list) return;
  const selected = selectedProfile || selectedPurchaseProfile();
  const waiting = availablePlayers()
    .filter((player) => {
      const interests = interestsForPlayer(player.id);
      return interests.length === 1 && selected &&
        interests[0].admin_id === selected.id;
    })
    .sort((a, b) => {
      const aDate = directEligibleAt(a.id);
      const bDate = directEligibleAt(b.id);
      return (aDate ? aDate.getTime() : Infinity) - (bDate ? bDate.getTime() : Infinity) ||
        a.name.localeCompare(b.name, 'it');
    });
  list.innerHTML = waiting.map(directWaitingCardHtml).join('');
  const empty = $('#direct-opportunities-empty');
  if (empty) empty.hidden = waiting.length > 0;
}
function purchaseSlotIndicatorsHtml(counts) {
  const limit = Math.max(0, counts.limit);
  const completed = Math.min(limit, counts.completed);
  const reserved = Math.min(Math.max(0, limit - completed), counts.reserved);
  const remaining = Math.max(0, limit - completed - reserved);
  const slots = [];
  for (let i = 0; i < completed; i++) {
    slots.push('<span class="purchase-slot is-completed" title="Acquisto completato">✓</span>');
  }
  for (let i = 0; i < reserved; i++) {
    slots.push('<span class="purchase-slot is-reserved" title="Posto riservato">◐</span>');
  }
  for (let i = 0; i < remaining; i++) {
    slots.push('<span class="purchase-slot is-free" title="Posto libero"></span>');
  }
  if (counts.occupied > limit) {
    slots.push('<span class="purchase-slot is-over" title="Oltre il limite">!</span>');
  }
  return '<div class="purchase-slots" aria-label="' +
    escapeHtml(purchaseCountsText(counts)) + '">' + slots.join('') + '</div>';
}
function selectedPurchaseProfile() {
  const teams = state.profiles.filter((profile) => profile.role === 'admin')
    .sort((a, b) => String(a.team_name).localeCompare(String(b.team_name), 'it'));
  if (!isSuperAdmin()) return state.profile;
  if (!state.purchaseTeamId || !teams.some((team) => team.id === state.purchaseTeamId)) {
    state.purchaseTeamId = teams.length ? teams[0].id : null;
  }
  return teams.find((team) => team.id === state.purchaseTeamId) || null;
}
function completedPurchaseItems() {
  const direct = state.directPurchases
    .filter((purchase) => purchase.status === 'active')
    .map((purchase) => ({ kind: 'direct', date: purchase.purchased_at,
      profileId: purchase.profile_id, teamName: purchase.team_name, purchase }));
  const auctions = state.auctions
    .filter((auction) => auction.status === 'validated' && auction.outcome === 'sold')
    .map((auction) => ({ kind: 'auction',
      date: auction.validated_at || auction.finished_at,
      profileId: auction.winner_profile_id, teamName: auction.winner_team_name,
      auction }));
  return direct.concat(auctions)
    .sort((a, b) => new Date(b.date) - new Date(a.date));
}
function completedAuctionCardHtml(auction) {
  return '<article class="card auction-card purchase-completed-card">' +
    '<div class="auction-card-main"><p class="eyebrow">Asta validata</p>' +
    '<h3>' + auctionPlayerHtml(auction) + '</h3>' +
    '<p>Asta svolta: <strong>' + escapeHtml(formatAuctionDateTime(auction.scheduled_at)) + '</strong>' +
    (auctionProposerText(auction) ? '<br><small>' + escapeHtml(auctionProposerText(auction)) + '</small>' : '') +
    '<br>Validata il <strong>' + escapeHtml(formatDate(auction.validated_at || auction.finished_at)) +
    '</strong></p><p class="auction-result">Acquisto tramite asta · ' +
    escapeHtml(auction.winner_team_name || '—') + ' · ' +
    escapeHtml(auction.final_price) + ' crediti</p>' + releaseSummaryHtml(auction) + '</div></article>';
}
function reservedPurchaseCardHtml(auction) {
  const pending = auction.status === 'awaiting_validation';
  return '<article class="card auction-card purchase-reserved-card">' +
    '<div class="auction-card-main"><p class="eyebrow">' +
    (pending ? 'Asta vinta in attesa di validazione' : 'Asta in corso: società in testa') +
    '</p><h3>' + auctionPlayerHtml(auction) + '</h3>' +
    '<p>Asta: <strong>' + escapeHtml(formatAuctionDateTime(auction.scheduled_at)) + '</strong>' +
    (auctionProposerText(auction) ? '<br><small>' + escapeHtml(auctionProposerText(auction)) + '</small>' : '') +
    '</p><p><strong>Posto riservato, acquisto non ancora completato.</strong> ' +
    escapeHtml(auction.leader_team_name || '—') + ' · ' +
    escapeHtml(auction.current_bid || 0) + ' crediti' +
    (pending ? ' · in attesa del SUPER ADMIN.' :
      ' · se un’altra società rilancia, il posto si libera.') + '</p></div>' +
    (pending ? releaseSummaryHtml(auction) +
      (auction.leader_profile_id === (state.profile && state.profile.id)
        ? '<p class="form-hint"><strong>' + (auction.release_name ? 'Svincolo scelto. Puoi cambiarlo finché il SUPER ADMIN non valida.' : 'Scegli ora lo svincolo stesso ruolo: senza scelta il SUPER ADMIN non può validare.') + '</strong></p>' +
          '<div class="button-row"><button class="btn btn-primary" type="button" data-action="choose-auction-release" data-auction-id="' + escapeHtml(auction.id) + '">' + (auction.release_name ? 'Cambia svincolo' : 'Scegli svincolo') + '</button></div>'
        : '<p class="form-hint">' + (auction.release_name ? 'Svincolo scelto dalla società vincente.' : 'In attesa che la società vincente scelga lo svincolo stesso ruolo.') + '</p>') : '') +
    '<div class="button-row"><a class="btn btn-secondary" href="aste.html?v=52&asta=' +
    escapeHtml(auction.id) + '">Vai all’asta</a></div></article>';
}
function renderPurchases() {
  if (PAGE !== 'purchases' || !$('#purchase-counter')) return;
  const teams = state.profiles.filter((profile) => profile.role === 'admin')
    .sort((a, b) => String(a.team_name).localeCompare(String(b.team_name), 'it'));
  const selected = selectedPurchaseProfile();
  const selectorWrap = $('#purchase-team-selector-wrap');
  const selector = $('#purchase-team-selector');
  if (selectorWrap) selectorWrap.hidden = !isSuperAdmin();
  if (selector && isSuperAdmin()) {
    const signature = teams.map((team) => team.id).join('|');
    if (selector.dataset.signature !== signature) {
      selector.innerHTML = teams.map((team) =>
        '<option value="' + escapeHtml(team.id) + '">' +
        escapeHtml(team.team_name) + '</option>').join('');
      selector.dataset.signature = signature;
    }
    if (selected) selector.value = selected.id;
  }
  const counts = selected ? purchaseCountsFor(selected.id) : myPurchaseCounts();
  const subtitle = $('#purchase-counter-subtitle');
  if (subtitle) subtitle.textContent = selected
    ? (isSuperAdmin() ? 'Società selezionata: ' + selected.team_name + '. ' : '') +
      'Acquisti completati, posti riservati e posti ancora liberi.'
    : 'Acquisti completati, posti riservati e posti ancora liberi.';
  $('#purchase-counter').innerHTML =
    '<div class="purchase-counter-main' +
    (purchaseLimitCompleted(counts) ? ' is-blocked' :
      purchaseSlotsFull(counts) ? ' is-full' : '') + '">' +
    '<div><span class="purchase-counter-label">Acquisti completati</span>' +
    '<strong class="purchase-counter-value">' + counts.completed + '/' + counts.limit +
    '</strong><span class="purchase-counter-team">' +
    escapeHtml(selected ? selected.team_name : 'Società') + '</span></div>' +
    purchaseSlotIndicatorsHtml(counts) +
    '<div class="purchase-counter-stats">' +
    '<span><strong>' + counts.completed + '</strong> completati</span>' +
    '<span><strong>' + counts.reserved + '</strong> riservati</span>' +
    '<span><strong>' + counts.remaining + '</strong> restanti</span></div></div>' +
    (purchaseLimitCompleted(counts)
      ? '<div class="purchase-limit-inline is-blocked"><strong>Limite completato ' +
        counts.completed + '/' + counts.limit + ':</strong> niente nuovi interessi, ' +
        'partecipazioni ad aste o acquisti.</div>'
      : purchaseSlotsFull(counts)
        ? '<div class="purchase-limit-inline"><strong>Ultimo posto riservato:</strong> ' +
          'niente acquisto diretto, nuove partecipazioni o offerte finché un posto non si libera.</div>'
        : counts.remaining === 1
          ? '<div class="purchase-limit-inline"><strong>Resta un solo posto:</strong> ' +
            'prima di occuparlo verrà mostrato un avviso grande e chiaro.</div>'
          : '');
  const adminBox = $('#purchase-limit-admin');
  if (adminBox) {
    adminBox.innerHTML = isSuperAdmin()
      ? '<form id="purchase-page-limit-form" class="purchase-limit-form">' +
        '<label for="purchase-page-limit">Limite massimo acquisti per società (SUPER ADMIN)</label>' +
        '<div class="auction-custom-row"><input id="purchase-page-limit" type="number" ' +
        'min="0" max="25" step="1" value="' + purchaseLimit() + '" required>' +
        '<button class="btn btn-primary" type="submit">Salva limite</button></div>' +
        '<p class="form-hint">Default 5. La modifica viene registrata; abbassare il limite ' +
        'rimuove interessi residui delle società già al limite.</p></form>'
      : '';
    const form = $('#purchase-page-limit-form');
    if (form) form.addEventListener('submit', handlePurchaseLimitSave);
  }

  renderDirectPurchases(selected);
  const reserved = selected ? state.auctions.filter((auction) =>
    auction.leader_profile_id === selected.id &&
    ['awaiting_validation','live','paused'].includes(auction.status))
    .sort((a, b) => {
      const order = { awaiting_validation: 0, live: 1, paused: 2 };
      return order[a.status] - order[b.status] ||
        new Date(a.scheduled_at) - new Date(b.scheduled_at);
    }) : [];
  $('#reserved-purchases').innerHTML = reserved.map(reservedPurchaseCardHtml).join('');
  $('#reserved-purchases-empty').hidden = reserved.length > 0;

  const teamFilter = $('#completed-team-filter');
  if (teamFilter) {
    const signature = teams.map((team) => team.id).join('|');
    if (teamFilter.dataset.signature !== signature) {
      teamFilter.innerHTML = '<option value="">Tutte le società</option>' +
        teams.map((team) => '<option value="' + escapeHtml(team.id) + '">' +
          escapeHtml(team.team_name) + '</option>').join('');
      teamFilter.dataset.signature = signature;
    }
    teamFilter.value = state.completedTeamFilter || '';
  }
  const typeFilter = $('#completed-type-filter');
  if (typeFilter) typeFilter.value = state.completedTypeFilter || '';
  const completed = completedPurchaseItems().filter((item) =>
    (!state.completedTeamFilter || item.profileId === state.completedTeamFilter) &&
    (!state.completedTypeFilter || item.kind === state.completedTypeFilter));
  $('#completed-purchases').innerHTML = completed.map((item) =>
    item.kind === 'direct' ? directPurchaseCardHtml(item.purchase) :
      completedAuctionCardHtml(item.auction)).join('');
  $('#completed-purchases-empty').hidden = completed.length > 0;

  $('#purchase-summary').innerHTML =
    '<div class="card purchase-summary-card"><div class="table-wrap">' +
    '<table class="data-table purchase-summary-table"><thead><tr>' +
    '<th>Società</th><th>Completati</th><th>Riservati</th><th>Restanti</th><th>Posti</th>' +
    '</tr></thead><tbody>' +
    teams.map((team) => {
      const teamCounts = purchaseCountsFor(team.id);
      return '<tr' + (selected && team.id === selected.id ? ' class="is-selected"' : '') +
        '><td><strong>' + escapeHtml(team.team_name) + '</strong>' +
        (purchaseLimitCompleted(teamCounts)
          ? '<br><span class="status-pill is-inactive">Limite completato</span>' : '') +
        '</td><td><strong>' + teamCounts.completed + '/' + teamCounts.limit +
        '</strong></td><td>' + teamCounts.reserved + '</td><td>' +
        teamCounts.remaining + '</td><td>' + purchaseSlotIndicatorsHtml(teamCounts) +
        '</td></tr>';
    }).join('') +
    '</tbody></table></div></div>';
}
async function handlePurchaseLimitSave(event) {
  if (event) event.preventDefault();
  if (!isSuperAdmin() || state.auctionBusy) return;
  const input = event && event.target
    ? event.target.querySelector('input[type="number"]')
    : $('#admin-purchase-limit');
  const limit = Number(input && input.value);
  if (!Number.isInteger(limit) || limit < 0 || limit > 25) {
    toast('Il limite acquisti deve essere un numero intero tra 0 e 25.', 'error');
    return;
  }
  if (limit === purchaseLimit()) {
    toast('Il limite acquisti è già ' + limit + ' per società.', 'info');
    return;
  }
  const warning = limit < purchaseLimit()
    ? 'Abbassando il limite, le società già al nuovo limite perderanno interessi residui e partecipazioni ad aste non iniziate. '
    : 'Alzando il limite, gli interessi rimossi in precedenza non verranno ripristinati automaticamente. ';
  if (!await confirmDialog('Modificare il limite acquisti?',
    warning + 'Nuovo limite: ' + limit + ' acquisti completati per società. La modifica verrà registrata.',
    'Salva limite', { largeWarning: true,
      warningText: '⚠ MODIFICA LIMITE ACQUISTI — CONTROLLA BENE' })) return;
  state.auctionBusy = true;
  renderAll();
  try {
    const { error } = await sb.rpc('market_set_purchase_limit', { p_limit: limit });
    if (error) throw error;
    await loadAll();
    toast('Limite acquisti impostato a ' + limit + ' per società.', 'success');
  } catch (error) {
    toast(friendlyError(error, 'Limite acquisti non salvato.'), 'error');
    try { await loadAll(); } catch (_) {}
  } finally {
    state.auctionBusy = false;
    renderAll();
  }
}

function releaseRecovery(cost, abroad) {
  return abroad ? Number(cost || 0) : Math.ceil(Number(cost || 0) / 2);
}
function releaseSummaryHtml(row) {
  if (!row || !row.release_name) return '';
  return '<p class="form-hint">Svincolo: <strong>' + escapeHtml(row.release_name) +
    '</strong> · ' + (row.release_abroad ? 'andato all’estero, recupero 100%' :
      'recupero 50% arrotondato per eccesso') + ' · recupero <strong>' +
    escapeHtml(formatTradeValue(row.release_recovery_credits)) +
    ' crediti</strong> · variazione saldo <strong>' +
    escapeHtml(formatTradeValue(row.credits_delta)) + ' crediti</strong>.</p>';
}
function chooseReleaseDialog(player, profileId, price) {
  const options = rosterForTeam(profileId).filter((row) => row.role === player.role);
  return new Promise((resolve) => {
    let modal = $('#release-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'release-modal'; modal.className = 'install-help-backdrop';
      modal.innerHTML = '<section class="install-help-card" role="dialog" aria-modal="true">' +
        '<h3 id="release-title"></h3><p id="release-intro"></p>' +
        '<label for="release-select">Giocatore da svincolare (stesso ruolo)</label>' +
        '<select id="release-select" class="form-input"></select>' +
        '<fieldset><legend>È andato all’estero?</legend>' +
        '<label><input type="radio" name="release-abroad" value="no" checked> No — recupero 50% del costo, arrotondato per eccesso; torna tra gli svincolati</label><br>' +
        '<label><input type="radio" name="release-abroad" value="yes"> Sì — recupero 100% del costo; non torna tra gli svincolati</label></fieldset>' +
        '<p id="release-calc" class="form-hint" aria-live="polite"></p>' +
        '<div class="button-row"><button class="btn btn-primary" id="release-ok" type="button">Conferma svincolo</button>' +
        '<button class="btn btn-secondary" id="release-cancel" type="button">Annulla</button></div></section>';
      document.body.appendChild(modal);
    }
    $('#release-title').textContent = 'Svincolo obbligatorio — ' + player.name;
    $('#release-intro').textContent = 'Per acquistare ' + player.name + ' (' +
      (ROLE_NAMES[player.role] || player.role) + ') a ' + price +
      ' crediti devi svincolare un giocatore dello stesso ruolo. Rosa e crediti verranno aggiornati.';
    const select = $('#release-select');
    select.innerHTML = options.map((row) => '<option value="' + escapeHtml(row.id) + '">' +
      escapeHtml(row.name) + ' · ' + escapeHtml(row.club || '') + ' · costo ' +
      escapeHtml(formatTradeValue(row.quotation)) + '</option>').join('');
    const calc = () => {
      const row = options.find((item) => item.id === select.value);
      const abroad = modal.querySelector('input[name="release-abroad"]:checked').value === 'yes';
      if (!row) { $('#release-calc').textContent = 'Nessun giocatore dello stesso ruolo in rosa.'; return; }
      const recovery = releaseRecovery(row.quotation, abroad);
      const available = residualCreditsFor(profileId);
      $('#release-calc').textContent = 'Calcolo: saldo ' + formatTradeValue(available) +
        ' − prezzo ' + price + ' + recupero ' + formatTradeValue(recovery) +
        ' = ' + formatTradeValue(available - price + recovery) + ' crediti.';
    };
    select.onchange = calc;
    modal.querySelectorAll('input[name="release-abroad"]').forEach((el) => el.onchange = calc);
    $('#release-cancel').onclick = () => { modal.hidden = true; resolve(null); };
    $('#release-ok').onclick = () => {
      const row = options.find((item) => item.id === select.value);
      if (!row) return;
      const abroad = modal.querySelector('input[name="release-abroad"]:checked').value === 'yes';
      modal.hidden = true; resolve({ rosterId: row.id, abroad, row });
    };
    modal.hidden = false; calc(); select.focus();
  });
}
async function handleChooseAuctionRelease(auctionId) {
  const auction = state.auctions.find((row) => row.id === auctionId);
  if (!auction || state.auctionBusy) return;
  const choice = await chooseReleaseDialog(
    { name: auction.player_name, role: auction.player_role },
    auction.leader_profile_id, auction.current_bid || 0);
  if (!choice) return;
  state.auctionBusy = true; renderAll();
  try {
    const { error } = await sb.rpc('auction_choose_release', {
      p_auction_id: auctionId, p_release_roster_id: choice.rosterId,
      p_release_abroad: choice.abroad
    });
    if (error) throw error;
    await loadAll();
    toast('Svincolo scelto: il SUPER ADMIN ora può validare l’asta.', 'success');
  } catch (error) {
    toast(friendlyError(error, 'Scelta svincolo non riuscita.'), 'error');
    try { await loadAll(); } catch (_) {}
  } finally { state.auctionBusy = false; renderAll(); }
}
async function handleDirectPurchase(playerId, button) {
  const player = state.players.find((row) => row.id === playerId);
  if (!player || state.busy || state.auctionBusy) return;
  const counts = myPurchaseCounts();
  const release = await chooseReleaseDialog(player, state.profile.id, 1);
  if (!release) return;
  if (purchaseSlotsFull(counts)) {
    toast(purchaseLimitBlockMessage(counts), 'error');
    renderAll();
    return;
  }
  if (counts.remaining === 1) {
    const warning = lastPurchaseSlotWarning(counts,
      'Stai per acquistare direttamente ' + player.name + ' a 1 credito.');
    if (!await confirmDialog(warning.title,
      warning.message + ' Svincolerai ' + release.row.name + (release.abroad ? ' (estero, recupero 100%)' : ' (recupero 50% arrotondato per eccesso)') + '; rosa e crediti verranno aggiornati. Il SUPER ADMIN potrà revocare e ripristinare tutto.',
      'Confermo: acquista ultimo posto', { largeWarning: true })) return;
  } else if (!await confirmDialog('Acquistare ora a 1 credito?',
    'Confermi l’acquisto diretto di ' + player.name + ' per 1 credito? ' +
    purchaseCountsText(counts) + '. Svincolerai ' + release.row.name + (release.abroad ? ' (estero, recupero 100%)' : ' (recupero 50% arrotondato per eccesso)') + '; rosa e crediti verranno aggiornati. Il SUPER ADMIN potrà revocare e ripristinare tutto.',
    'Acquista ora')) return;
  state.busy = true; state.auctionBusy = true;
  if (button) button.disabled = true;
  renderAll();
  try {
    const key = window.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    const { error } = await sb.rpc('direct_purchase_player', {
      p_player_id: playerId, p_idempotency_key: key,
      p_release_roster_id: release.rosterId, p_release_abroad: release.abroad
    });
    if (error) throw error;
    const modal = $('#player-modal'); if (modal) modal.hidden = true;
    state.modalPlayerId = null;
    await loadAll();
    toast('Acquisto registrato: ' + player.name + ' entra in rosa, ' + release.row.name + ' svincolato. ' +
      purchaseCountsText(myPurchaseCounts()) + '.', 'success');
  } catch (error) {
    toast(friendlyError(error, 'Acquisto diretto non riuscito.'), 'error');
    try { await loadAll(); } catch (_) {}
  } finally {
    state.busy = false; state.auctionBusy = false;
    renderAll();
  }
}
async function handleDirectPurchaseRevoke(purchaseId) {
  const purchase = state.directPurchases.find((row) => row.id === purchaseId);
  if (!purchase || !isSuperAdmin() || state.auctionBusy) return;
  if (!await confirmDialog('Revocare l’acquisto diretto?',
    'L’acquisto di ' + purchase.player_name + ' da parte di ' + purchase.team_name +
    ' sparirà dai risultati validi, rosa e crediti verranno ripristinati, il giocatore tornerà svincolato, l’interesse originario verrà ripristinato e il countdown di 2 giorni ripartirà dalla revoca.',
    'Revoca acquisto')) return;
  state.auctionBusy = true;
  renderAll();
  try {
    const { error } = await sb.rpc('direct_purchase_admin_revoke', {
      p_purchase_id: purchaseId
    });
    if (error) throw error;
    await loadAll();
    toast('Acquisto diretto revocato: posto liberato e countdown di 2 giorni ripartito.', 'success');
  } catch (error) {
    toast(friendlyError(error, 'Revoca non riuscita.'), 'error');
    try { await loadAll(); } catch (_) {}
  } finally {
    state.auctionBusy = false;
    renderAll();
  }
}
async function handleAutoAuctionsToggle() {
  if (!isSuperAdmin() || state.auctionBusy) return;
  const next = !autoAuctionsEnabled();
  if (!await confirmDialog(
    next ? 'Riattivare la programmazione automatica?' : 'Disattivare la programmazione automatica?',
    next
      ? 'Da venerdì 08/01/2027 alle 21:00 il sistema programmerà automaticamente i giocatori con almeno due interessi nei giorni senza Serie A alle 21:00 e gestirà i recuperi. Le date previste precise torneranno visibili in Aste, Svincolati e Classifica interessi.'
      : 'Non verranno create nuove aste automatiche né recuperi automatici. Le aste già programmate e quelle manuali non verranno annullate.',
    next ? 'Riattiva' : 'Disattiva')) return;
  state.auctionBusy = true;
  renderAll();
  try {
    const { error } = await sb.rpc('market_set_auto_auctions_enabled', { p_enabled: next });
    if (error) throw error;
    await loadAll();
    toast(next ? 'Programmazione automatica riattivata.' : 'Programmazione automatica disattivata.', 'success');
  } catch (error) {
    toast(friendlyError(error, 'Impostazione non salvata.'), 'error');
    try { await loadAll(); } catch (_) {}
  } finally {
    state.auctionBusy = false;
    renderAll();
  }
}
function predictedAuctionCardHtml(item) {
  const teams = Array.isArray(item.teams) ? item.teams : [];
  const eligibleTeams = Array.isArray(item.eligible_teams) ? item.eligible_teams : [];
  const chips = teams.map((name) =>
    '<span class="chip' + (state.profile && name === state.profile.team_name ? ' is-mine' : '') + '">' +
    escapeHtml(name) + (state.profile && name === state.profile.team_name ? ' (tu)' : '') +
    '</span>').join('');
  return '<article class="card auction-card status-predicted">' +
    '<div class="auction-card-main"><p class="eyebrow">Prevista · non ancora programmata</p>' +
    '<h3><span class="role-badge role-badge-small role-' + escapeHtml(item.player_role) + '">' +
    escapeHtml(item.player_role) + '</span> <strong>' + escapeHtml(item.player_name) + '</strong>' +
    '<span class="muted"> · ' + escapeHtml(ROLE_NAMES[item.player_role] || item.player_role) +
    ' · ' + escapeHtml(item.player_team) +
    (item.player_quotation !== null && item.player_quotation !== undefined
      ? ' · Quotazione ' + escapeHtml(formatQuotation(item.player_quotation)) : '') +
    '</span></h3>' +
    '<p>Asta automatica prevista: <strong>' +
    escapeHtml(formatAuctionDateTime(item.predicted_at)) + '</strong></p>' +
    '<p class="muted">' + escapeHtml(item.interest_count) +
    (item.interest_count === 1 ? ' interesse' : ' interessi') + ' · ' +
    escapeHtml(item.eligible_count) + ' società con posto acquisti libero' +
    (eligibleTeams.length ? ': ' + escapeHtml(eligibleTeams.join(', ')) : '') + '.</p>' +
    '<div class="chip-list">' + chips + '</div>' +
    '<p class="form-hint">Data prevista in base agli interessi attuali; può cambiare se cambiano gli interessi, se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla. Puoi aggiungerti manifestando interesse fino all’avvio effettivo.</p>' +
    auctionProposalHtml(item.player_id, "predicted") +
    '</div></article>';
}
function renderPredictedAuctions() {
  const list = $('#auction-predicted-list');
  if (!list) return;
  const items = autoAuctionPreviewItems();
  const empty = $('#auction-predicted-empty');
  const note = $('#auction-predicted-note');
  list.innerHTML = items.map(predictedAuctionCardHtml).join('');
  if (empty) {
    empty.hidden = items.length > 0;
    const title = empty.querySelector('h3');
    const text = empty.querySelector('p');
    if (!autoAuctionsEnabled()) {
      if (title) title.textContent = 'Programmazione automatica disattivata';
      if (text) text.textContent = 'Nessuna data automatica prevista: il SUPER ADMIN programmerà le aste manualmente.';
    } else if (!state.autoAuctionPreviewAvailable) {
      if (title) title.textContent = 'Previsioni in caricamento';
      if (text) text.textContent = 'Stiamo calcolando giorno, data e ora previsti in base agli interessi attuali.';
    } else {
      if (title) title.textContent = 'Nessuna asta automatica prevista';
      if (text) text.textContent = 'Al momento non ci sono giocatori con almeno due società interessate con un posto acquisti libero e senza un’asta già programmata.';
    }
  }
  if (note) {
    note.textContent = !autoAuctionsEnabled()
      ? 'Automazione disattivata dal SUPER ADMIN: queste date non vengono generate e le aste restano manuali.'
      : items.length
        ? 'Queste sono previsioni precise in base agli interessi attuali, non aste già create. Le aste automatiche vengono programmate dal sistema da venerdì 08/01/2027 alle 21:00 nei giorni senza Serie A; le date possono cambiare se cambiano gli interessi, se una società interessata propone un’altra data in un giorno senza Serie A o se il SUPER ADMIN sposta/annulla.'
        : 'Quando un giocatore avrà almeno due interessi eleggibili, qui compariranno giorno, data e ora previsti.';
  }
}
function renderAuctions() {
  if (PAGE !== 'auctions' || !$('#auction-open-list')) return;
  const preserved = {};
  ['auction-custom-amount','auction-admin-datetime','auction-schedule-at'].forEach((id) => {
    const el = document.getElementById(id);
    if (el && el.value) preserved[id] = el.value;
  });
  const preservedProposals = {};
  $$('.auction-proposal').forEach((box) => {
    const date = box.querySelector('[data-proposal-date]');
    const time = box.querySelector('[data-proposal-time]');
    if (box.dataset.proposalKey && ((date && date.value) || (time && time.value))) {
      preservedProposals[box.dataset.proposalKey] = {
        date: date ? date.value : "", time: time ? time.value : ""
      };
    }
  });
  renderAuctionScheduleForm();
  renderPredictedAuctions();
  const openStatuses = ['live','paused','waiting','awaiting_validation','scheduled'];
  const open = state.auctions.filter((a) => openStatuses.includes(a.status))
    .sort((a, b) => openStatuses.indexOf(a.status) - openStatuses.indexOf(b.status) ||
      new Date(a.scheduled_at) - new Date(b.scheduled_at));
  $('#auction-open-list').innerHTML = open.map(auctionCardHtml).join('');
  $('#auction-open-empty').hidden = open.length > 0;
  const selected = state.auctions.find((a) => a.id === state.selectedAuctionId && a.status !== 'cancelled');
  $('#auction-room').innerHTML = selected ? auctionRoomHtml(selected) : '';
  Object.entries(preserved).forEach(([id, value]) => {
    const el = document.getElementById(id);
    if (el && !el.value) el.value = value;
  });
  $$('.auction-proposal').forEach((box) => {
    const saved = preservedProposals[box.dataset.proposalKey];
    if (!saved) return;
    const date = box.querySelector('[data-proposal-date]');
    const time = box.querySelector('[data-proposal-time]');
    if (date && saved.date) date.value = saved.date;
    if (time && saved.time) time.value = saved.time;
  });
  updateAuctionClock();
}
function updateAuctionClock() {
  const el = $('#auction-timer-value');
  if (!el) return;
  const auction = state.auctions.find((a) => a.id === state.selectedAuctionId);
  if (auction) el.textContent = auctionTimerText(auction);
}
async function auctionRpc(name, args, successMessage) {
  if (state.auctionBusy) return null;
  state.auctionBusy = true;
  renderAuctions();
  try {
    const { data, error } = await sb.rpc(name, args || {});
    if (error) throw error;
    if (data && data.server_now) {
      state.auctionServerOffsetMs = new Date(data.server_now).getTime() - Date.now();
    }
    if (data && data.auction && data.auction.status === 'cancelled') {
      if (state.selectedAuctionId === data.auction.id) state.selectedAuctionId = null;
      if (PAGE === 'auctions') {
        const url = new URL(window.location.href);
        if (url.searchParams.get('asta') === data.auction.id) {
          url.searchParams.delete('asta');
          window.history.replaceState({}, '', url);
        }
      }
      /* Rimuovi subito sala/card dallo stato locale, prima del ricaricamento. */
      state.auctions = state.auctions.filter((a) => a.id !== data.auction.id);
      state.auctionParticipants = state.auctionParticipants.filter((row) => row.auction_id !== data.auction.id);
      state.auctionPresence = state.auctionPresence.filter((row) => row.auction_id !== data.auction.id);
      state.auctionBids = state.auctionBids.filter((row) => row.auction_id !== data.auction.id);
      state.auctionEvents = state.auctionEvents.filter((row) => row.auction_id !== data.auction.id);
      renderAuctions();
    } else if (data && data.auction && data.auction.id) {
      state.selectedAuctionId = data.auction.id;
    }
    await loadAll();
    if (successMessage) toast(successMessage, 'success');
    return data;
  } catch (error) {
    toast(friendlyError(error, 'Operazione asta non riuscita.'), 'error');
    try { await loadAll(); } catch (_) {}
    return null;
  } finally {
    state.auctionBusy = false;
    renderAll();
  }
}
async function auctionHeartbeat() {
  if (PAGE !== 'auctions' || !state.profile || state.auctionBusy) return;
  const auction = state.auctions.find((a) => a.id === state.selectedAuctionId);
  const mine = auction ? auctionMyParticipant(auction.id) : null;
  const canHeartbeat = auction && (isSuperAdmin() || (mine && mine.status === 'active')) &&
    !['validated','cancelled'].includes(auction.status);
  try {
    const { data, error } = canHeartbeat
      ? await sb.rpc('auction_heartbeat', { p_auction_id: auction.id })
      : await sb.rpc('auction_refresh_all');
    if (error) throw error;
    if (data && data.server_now) {
      state.auctionServerOffsetMs = new Date(data.server_now).getTime() - Date.now();
    }
    const next = data && data.auction;
    if (!canHeartbeat && auction) {
      const visible = await sb.from('auctions').select('id')
        .eq('id', auction.id).neq('status', 'cancelled').maybeSingle();
      if (!visible.error && !visible.data) {
        state.lastAuctionPollLoad = Date.now();
        await loadAll();
        return;
      }
    }
    if ((!canHeartbeat && Date.now() - state.lastAuctionPollLoad > 15000) ||
        (canHeartbeat && (!next || next.status !== auction.status ||
        next.current_bid !== auction.current_bid ||
        next.bid_deadline_at !== auction.bid_deadline_at ||
        next.leader_profile_id !== auction.leader_profile_id))) {
      state.lastAuctionPollLoad = Date.now();
      await loadAll();
    } else {
      updateAuctionClock();
    }
  } catch (error) {
    console.warn('Heartbeat asta non riuscito', error);
  }
}
function startAuctionLoops() {
  stopAuctionLoops();
  auctionHeartbeat();
  state.auctionHeartbeatTimer = setInterval(auctionHeartbeat, 3000);
  state.auctionClockTimer = setInterval(updateAuctionClock, 250);
}
function stopAuctionLoops() {
  if (state.auctionHeartbeatTimer) clearInterval(state.auctionHeartbeatTimer);
  if (state.auctionClockTimer) clearInterval(state.auctionClockTimer);
  state.auctionHeartbeatTimer = null;
  state.auctionClockTimer = null;
}
async function handleAuctionAction(actionEl) {
  const action = actionEl.dataset.auctionAction;
  const auctionId = actionEl.dataset.auctionId;
  const auction = state.auctions.find((a) => a.id === auctionId);
  if (action === 'open') {
    state.selectedAuctionId = auctionId;
    const url = new URL(window.location.href);
    url.searchParams.set('asta', auctionId);
    window.history.replaceState({}, '', url);
    renderAuctions();
    const room = $('#auction-room');
    if (room) room.scrollIntoView({ behavior: 'smooth', block: 'start' });
    auctionHeartbeat();
    return;
  }
  if (action === 'propose-date') {
    const playerId = actionEl.dataset.playerId;
    const player = state.players.find((row) => row.id === playerId);
    const box = actionEl.closest('.auction-proposal');
    const date = box ? box.querySelector('[data-proposal-date]').value : "";
    const time = box ? box.querySelector('[data-proposal-time]').value : "";
    if (!player || !date) { toast('Scegli una data in un giorno senza Serie A.', 'error'); return; }
    if (!auctionDayAllowed(date)) {
      toast('Data non consentita: le aste si svolgono solo nei giorni senza Serie A (1, 4, 8, 12, 13, 14, 19, 20, 21, 26, 27 e 28 gennaio, 2 e 3 febbraio 2027; dopo il 3 febbraio martedì, mercoledì o giovedì).', 'error');
      return;
    }
    const current = auctionForPlayer(playerId);
    const preview = autoAuctionPreviewForPlayer(playerId);
    const currentText = current
      ? formatAuctionDateTime(current.scheduled_at)
      : preview ? formatAuctionDateTime(preview.predicted_at) + ' (prevista)' : 'non ancora programmata';
    if (!await confirmDialog('Spostare subito l’asta?',
      'Asta di ' + player.name + ': data attuale ' + currentText +
      '. Proponi ' + date + (time ? ' alle ' + time : ' nel primo slot libero dalle 21:00') +
      ' (Europe/Rome). Confermando, l’asta si sposta immediatamente senza approvazione e tutti vedranno che l’ha proposta ' +
      (state.profile ? state.profile.team_name : 'la tua società') + '.',
      'Sposta asta')) return;
    await auctionRpc('auction_propose_date', {
      p_player_id: playerId, p_date: date, p_time: time || null
    }, 'Data proposta registrata: asta spostata subito e visibile a tutti.');
    return;
  }
  if (!auction) return;
  if (action === 'join') {
    const counts = myPurchaseCounts();
    if (purchaseSlotsFull(counts)) {
      toast(purchaseLimitBlockMessage(counts), 'error');
      renderAll();
      return;
    }
    if (!await confirmDialog('Manifestare interesse e partecipare?',
      'Verrà registrato il tuo interesse per questo giocatore e sarai aggiunta alle società partecipanti finché l’asta non viene avviata. ' +
      purchaseCountsText(counts) + '.',
      'Partecipa')) return;
    state.selectedAuctionId = auctionId;
    await auctionRpc('auction_join', { p_auction_id: auctionId },
      'Interesse manifestato: ora sei tra le società partecipanti.');
  } else if (action === 'start') {
    if (isSuperAdmin()) {
      const participants = auctionParticipants(auctionId).filter((p) => p.status === 'active');
      const present = participants.filter((p) =>
        auctionParticipantPresence(auction, p).key === 'present').length;
      const early = auctionServerNow() < new Date(auction.scheduled_at).getTime();
      if ((early || present < participants.length) && !await confirmDialog(
        'Avviare comunque?',
        'Come SUPER ADMIN puoi avviare anche ' +
          (early ? 'prima dell’orario programmato' : 'se manca qualche società') +
          '. Presenti ora: ' + present + ' su ' + participants.length + '.',
        'Avvia comunque')) return;
    }
    await auctionRpc('auction_start', { p_auction_id: auctionId }, 'Asta avviata: 25 secondi per la prima offerta.');
  } else if (action === 'bid-plus' || action === 'bid-custom') {
    const amount = action === 'bid-plus'
      ? Number(actionEl.dataset.amount)
      : Number(($('#auction-custom-amount') || {}).value);
    if (!Number.isInteger(amount) || amount < 1) {
      toast('Inserisci un importo totale valido in crediti.', 'error');
      return;
    }
    const counts = myPurchaseCounts();
    if (purchaseSlotsFull(counts)) {
      toast(purchaseLimitBlockMessage(counts), 'error');
      renderAll();
      return;
    }
    if (counts.remaining === 1 && !state.lastSlotWarnedAuctionIds.has(auctionId)) {
      const warning = lastPurchaseSlotWarning(counts,
        'Stai per offrire ' + amount + ' crediti per ' + auction.player_name +
        ': se vai in testa, questa asta riserverà l’ultimo posto disponibile.');
      if (!await confirmDialog(warning.title,
        warning.message + ' Se un’altra società ti supera, il posto riservato si libererà.',
        'Confermo offerta ultimo posto', { largeWarning: true })) return;
      state.lastSlotWarnedAuctionIds.add(auctionId);
    }
    const key = window.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = Math.random() * 16 | 0;
          return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    await auctionRpc('auction_bid', {
      p_auction_id: auctionId, p_amount: amount, p_idempotency_key: key
    }, 'Offerta registrata: ' + amount + ' crediti.');
  } else if (action === 'leave') {
    if (!await confirmDialog('Lasciare il giocatore?',
      'La scelta è definitiva per questa asta e non potrai rientrare.', 'Lascia giocatore')) return;
    await auctionRpc('auction_leave', { p_auction_id: auctionId }, 'Hai lasciato il giocatore.');
  } else if (action === 'admin-pause') {
    await auctionRpc('auction_admin_pause', { p_auction_id: auctionId }, 'Asta sospesa.');
  } else if (action === 'admin-resume') {
    if (!await confirmDialog('Riprendere ora?',
      'Il timer ripartirà dal tempo rimasto anche se qualche società risulta disconnessa.', 'Riprendi')) return;
    await auctionRpc('auction_admin_resume', { p_auction_id: auctionId }, 'Asta ripresa.');
  } else if (action === 'admin-exclude') {
    if (!await confirmDialog('Escludere la società?',
      'La società non potrà più partecipare a questa asta.', 'Escludi')) return;
    await auctionRpc('auction_admin_exclude', {
      p_auction_id: auctionId, p_profile_id: actionEl.dataset.profileId
    }, 'Società esclusa dall’asta.');
  } else if (action === 'admin-cancel') {
    if (!await confirmDialog('Annullare l’asta?',
      'L’asta verrà chiusa senza risultato validato, sparirà subito dalla sezione Aste e libererà l’eventuale posto riservato dalla società in testa.', 'Annulla asta')) return;
    await auctionRpc('auction_admin_cancel', { p_auction_id: auctionId, p_note: null }, 'Asta annullata.');
  } else if (action === 'admin-validate') {
    const winnerCounts = auction.leader_profile_id
      ? purchaseCountsFor(auction.leader_profile_id) : null;
    const completesLimit = Boolean(winnerCounts &&
      winnerCounts.completed + 1 >= winnerCounts.limit);
    const message = completesLimit
      ? 'Validando, ' + auction.leader_team_name + ' completerà ' +
        winnerCounts.limit + '/' + winnerCounts.limit +
        ' acquisti e non potrà più manifestare interessi, partecipare ad aste o acquistare altri giocatori. Gli interessi residui e le partecipazioni ad aste non iniziate verranno rimossi. Validando: ' + auction.player_name + ' entra in rosa, ' + auction.release_name + ' viene svincolato e crediti aggiornati (' + formatTradeValue(auction.credits_delta) + ').'
      : auction.leader_profile_id ? 'Validando: ' + auction.player_name + ' entra in rosa, ' + auction.release_name + ' viene svincolato e crediti aggiornati (' + formatTradeValue(auction.credits_delta) + ').' : 'Asta senza offerte: verrà validata come invenduta.';
    if (!await confirmDialog(completesLimit ? 'ATTENZIONE: ultimo acquisto della società' :
      'Validare il risultato?', message, 'Valida',
      completesLimit ? { largeWarning: true,
        warningText: '⚠ VALIDAZIONE ULTIMO ACQUISTO — ' + auction.leader_team_name } : {})) return;
    await auctionRpc('auction_admin_validate', { p_auction_id: auctionId },
      'Risultato validato: acquisto completato in sezione Acquisti.');
  } else if (action === 'admin-reject') {
    if (!await confirmDialog('Non validare il risultato?',
      'L’asta sparirà subito dalla sezione Aste, il posto riservato dalla società vincente si libererà e potrai programmarne una nuova dal modulo.', 'Non validare')) return;
    await auctionRpc('auction_admin_reject', { p_auction_id: auctionId, p_note: null },
      'Risultato non validato: posto riservato liberato.');
  } else if (action === 'admin-reschedule' || action === 'admin-repeat') {
    const input = $('#auction-admin-datetime');
    if (!input || !input.value) { toast('Scegli data e ora.', 'error'); return; }
    const scheduledAt = new Date(input.value).toISOString();
    await auctionRpc(action === 'admin-reschedule' ? 'auction_reschedule' : 'auction_admin_repeat',
      { p_auction_id: auctionId, p_scheduled_at: scheduledAt },
      action === 'admin-reschedule' ? 'Asta riprogrammata.' : 'Nuova asta programmata.');
  }
}


/* ---------- Eventi ---------- */
/* ---------- PWA v41: service worker, installazione, notifiche push ----------
   Backend (altro agente): tabelle push_subscriptions e
   notification_preferences (categorie interessi, aste, promemoria, live,
   acquisti, annunci), RPC push_subscribe(p_endpoint, p_p256dh, p_auth, p_user_agent)
   e push_unsubscribe(p_endpoint), Edge Function push-sender (action "test").
   La chiave pubblica VAPID arriva da config.js
   (window.FANTA_CONFIG.vapidPublicKey).
   Promemoria asta: un solo avviso 10 minuti prima dell'asta. */
const NOTIFICATION_CATEGORIES = ["interessi", "aste", "promemoria", "live", "acquisti", "annunci"];
/* Gruppi UI -> colonne granulari notification_preferences (backend v41). */
const NOTIFICATION_CATEGORY_COLUMNS = {
  interessi: ["interessi_nuovo", "interessi_unico_perso"],
  aste: ["aste_programmata", "aste_cambio_data", "aste_partecipante"],
  promemoria: ["promemoria_10min"],
  live: ["live_iniziata", "live_outbid", "live_conclusa", "live_validazione"],
  acquisti: ["acquisti_diretto_disponibile", "acquisti_conferma", "acquisti_limite"],
  annunci: ["annunci_mercato"]
};
let swRegistration = null;
let deferredInstallPrompt = null;
let notificationPrefsLoaded = false;
let notificationPrefs = null;

function vapidPublicKey() {
  const cfg = window.FANTA_CONFIG || {};
  return String(cfg.vapidPublicKey || "").trim();
}
function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}
function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;
}
function isIosDevice() {
  return /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return null;
  if (swRegistration) return swRegistration;
  try {
    swRegistration = await navigator.serviceWorker.register("sw.js", { scope: "./" });
    return swRegistration;
  } catch (error) {
    console.warn("Service worker non registrato", error);
    return null;
  }
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data && event.data.type === "push-subscription-changed") {
      syncPushSubscriptionIfGranted(true);
    }
  });
}
function renderInstallAppButtons() {
  const installed = isStandaloneApp();
  $$("[data-install-app]").forEach((button) => {
    button.classList.toggle("is-installed", installed);
    button.disabled = installed;
    button.setAttribute("aria-label", installed
      ? "App installata sulla schermata Home"
      : "Installa app sulla schermata Home");
    button.title = installed
      ? "App installata sulla schermata Home"
      : "Installa app sulla schermata Home";
    const label = button.querySelector("[data-install-label]");
    const shortLabel = button.querySelector("[data-install-label-short]");
    if (label) label.textContent = installed ? "App installata" : "Installa app";
    if (shortLabel) shortLabel.textContent = installed ? "Installata" : "Installa";
    const icon = button.querySelector(".header-install-icon path");
    if (icon) icon.setAttribute("d", installed
      ? "M5 12.5 10 17.5 19 6.5"
      : "M12 3v11m0 0 4-4m-4 4-4-4M5 17v3h14v-3");
  });
  const pageButton = $("#notif-install-button");
  if (pageButton) {
    pageButton.hidden = installed;
    pageButton.disabled = installed;
    pageButton.textContent = installed ? "App installata" : "Installa app";
  }
}
let installHelpReturnFocus = null;
function closeInstallHelp() {
  const modal = $("#install-help-modal");
  if (modal) modal.hidden = true;
  if (installHelpReturnFocus && document.contains(installHelpReturnFocus)) {
    installHelpReturnFocus.focus();
  }
  installHelpReturnFocus = null;
}
function openInstallHelp() {
  let modal = $("#install-help-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "install-help-modal";
    modal.className = "install-help-backdrop";
    modal.hidden = true;
    modal.innerHTML = `
      <section class="install-help-card" role="dialog" aria-modal="true"
        aria-labelledby="install-help-title" aria-describedby="install-help-intro">
        <p class="eyebrow">Web app FANTA</p>
        <h3 id="install-help-title">Installa l’app sulla Home</h3>
        <p id="install-help-intro"></p>
        <ol class="install-help-steps" id="install-help-steps"></ol>
        <button class="btn btn-primary install-help-close" type="button"
          data-close-install-help>Ho capito</button>
      </section>`;
    document.body.appendChild(modal);
    modal.addEventListener("click", (event) => {
      if (event.target === modal || event.target.closest("[data-close-install-help]")) {
        closeInstallHelp();
      }
    });
  }
  const ios = isIosDevice();
  const intro = modal.querySelector("#install-help-intro");
  const steps = modal.querySelector("#install-help-steps");
  intro.textContent = ios
    ? "Su iPhone e iPad l’installazione si fa da Safari, in pochi tocchi:"
    : "Se il browser non mostra subito la finestra di installazione, usa il suo menu:";
  steps.innerHTML = (ios
    ? [
        "Apri questa pagina in <strong>Safari</strong>.",
        "Tocca <strong>Condividi</strong> nella barra di Safari.",
        "Scegli <strong>Aggiungi alla schermata Home</strong>.",
        "Tocca <strong>Aggiungi</strong>, poi apri <strong>Portale Interattivo FANTA CASTRONUOVO</strong> dalla Home e attiva le notifiche."
      ]
    : [
        "Apri il menu del browser (<strong>⋮</strong>).",
        "Scegli <strong>Installa app</strong> oppure <strong>Aggiungi a schermata Home</strong>.",
        "Conferma con <strong>Installa</strong>.",
        "Apri <strong>FANTA</strong> dalla Home e attiva le notifiche."
      ]).map((step) => `<li>${step}</li>`).join("");
  installHelpReturnFocus = document.activeElement;
  modal.hidden = false;
  const closeButton = modal.querySelector("[data-close-install-help]");
  if (closeButton) closeButton.focus();
}
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  renderInstallAppButtons();
  renderNotificationsPage();
});
window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  renderInstallAppButtons();
  renderNotificationsPage();
  toast("App Portale Interattivo FANTA CASTRONUOVO installata su questo dispositivo.", "success");
});
async function promptInstallApp() {
  if (isStandaloneApp()) {
    renderInstallAppButtons();
    toast("L’app è già installata su questo dispositivo.", "success");
    return;
  }
  if (!deferredInstallPrompt) {
    openInstallHelp();
    return;
  }
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  try {
    await promptEvent.prompt();
    await promptEvent.userChoice;
  } catch (_) {
    openInstallHelp();
  }
  renderInstallAppButtons();
  renderNotificationsPage();
}
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}
function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}
async function currentPushSubscription() {
  if (!pushSupported()) return null;
  try {
    const registration = swRegistration ||
      await withTimeout(registerServiceWorker(), 8000, "Service worker non pronto.");
    if (!registration) return null;
    return await withTimeout(registration.pushManager.getSubscription(), 8000,
      "Lettura iscrizione notifiche troppo lenta.");
  } catch (_) { return null; }
}
async function savePushSubscription(subscription) {
  const json = subscription.toJSON();
  const keys = json.keys || {};
  const { error } = await sb.rpc("push_subscribe", {
    p_endpoint: subscription.endpoint,
    p_p256dh: keys.p256dh,
    p_auth: keys.auth,
    p_user_agent: navigator.userAgent
  });
  if (error) throw error;
}
/* A ogni accesso, se permesso e iscrizione esistono già, riallinea il
   backend: copre rotazione endpoint e cambio società sullo stesso telefono. */
async function syncPushSubscriptionIfGranted(force) {
  if (!sb || !state.profile || !vapidPublicKey() || !pushSupported()) return;
  if (Notification.permission !== "granted") return;
  try {
    const subscription = await currentPushSubscription();
    if (subscription) await savePushSubscription(subscription);
    else if (force) renderNotificationsPage();
  } catch (error) {
    console.warn("Iscrizione push non risincronizzata", error);
  }
}
async function enablePushNotifications() {
  if (!vapidPublicKey()) {
    const message = "Notifiche in attivazione: il servizio di invio non è ancora attivo.";
    toast(message, "info");
    renderNotificationsPage();
    return { ok: false, permission: pushSupported() ? Notification.permission : "unsupported", message };
  }
  if (!pushSupported()) {
    const message = isIosDevice() && !isStandaloneApp()
      ? "Prima installa l’app: Safari, Condividi, Aggiungi alla schermata Home, poi aprila da lì."
      : "Questo browser non supporta le notifiche push.";
    toast(message, "error");
    return { ok: false, permission: "unsupported", message };
  }
  const button = $("#notif-enable-button");
  if (button) button.disabled = true;
  let permission = Notification.permission;
  try {
    permission = await Notification.requestPermission();
    if (permission !== "granted") {
      const message = permission === "denied"
        ? "Permesso negato: riattivalo dalle impostazioni di notifiche del telefono/browser, poi riprova."
        : "Permesso non concesso: tocca di nuovo Attiva notifiche e consenti le notifiche.";
      toast(message, "error");
      return { ok: false, permission, message };
    }
    /* Da qui il permesso è concesso: anche se iscrizione o salvataggio
       tardano/falliscono, il popup deve chiudersi (niente blocco in Home).
       L'iscrizione eventualmente creata resta sul dispositivo e viene
       risincronizzata al prossimo accesso da syncPushSubscriptionIfGranted. */
    const registration = await withTimeout(navigator.serviceWorker.ready, 10000,
      "App non ancora pronta per le notifiche: riaprila e riprova dalla sezione Notifiche.");
    swRegistration = registration;
    let subscription = await withTimeout(registration.pushManager.getSubscription(), 8000,
      "Lettura iscrizione notifiche troppo lenta: riprova dalla sezione Notifiche.");
    if (!subscription) {
      subscription = await withTimeout(registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey())
      }), 15000, "Iscrizione notifiche troppo lenta: riprova dalla sezione Notifiche.");
    }
    await withTimeout(savePushSubscription(subscription), 12000,
      "Permesso concesso, ma salvataggio non riuscito: riapri l’app o riprova dalla sezione Notifiche.");
    toast("Notifiche attive su questo dispositivo.", "success");
    return { ok: true, permission, subscription };
  } catch (error) {
    console.warn(error);
    const message = friendlyError(error, "Attivazione notifiche non riuscita. Riprova dalla sezione Notifiche.");
    toast(message, "error");
    return { ok: false, permission, message, error };
  } finally {
    if (button) button.disabled = false;
    renderNotificationsPage();
  }
}
async function disablePushNotifications() {
  const button = $("#notif-disable-button");
  if (button) button.disabled = true;
  try {
    const subscription = await currentPushSubscription();
    if (subscription) {
      if (sb) {
        const { error } = await sb.rpc("push_unsubscribe", { p_endpoint: subscription.endpoint });
        if (error) console.warn("push_unsubscribe non registrato", error);
      }
      await subscription.unsubscribe();
    }
    toast("Notifiche disattivate su questo dispositivo.", "success");
  } catch (error) {
    console.warn(error);
    toast(friendlyError(error, "Disattivazione non riuscita. Riprova."), "error");
  } finally {
    if (button) button.disabled = false;
    renderNotificationsPage();
  }
}
async function sendTestNotification() {
  if (!vapidPublicKey()) {
    toast("Notifiche in attivazione: la prova sarà possibile a configurazione completata.", "info");
    return;
  }
  const subscription = await currentPushSubscription();
  if (!subscription) {
    toast("Attiva prima le notifiche su questo dispositivo.", "error");
    renderNotificationsPage();
    return;
  }
  const button = $("#notif-test-button");
  if (button) button.disabled = true;
  try {
    const { data, error } = await sb.functions.invoke("push-sender", { body: { action: "test" } });
    if (error) throw error;
    if (data && data.ok === false) throw new Error(data.error || "Invio di prova non riuscito.");
    toast("Notifica di prova inviata: controlla questo dispositivo.", "success");
  } catch (error) {
    console.warn(error);
    toast(friendlyError(error, "Notifica di prova non riuscita. Riprova tra poco."), "error");
  } finally {
    if (button) button.disabled = false;
  }
}
function defaultNotificationPrefs() {
  const prefs = {};
  NOTIFICATION_CATEGORIES.forEach((key) => { prefs[key] = true; });
  return prefs;
}
async function loadNotificationPreferences() {
  notificationPrefs = defaultNotificationPrefs();
  if (!sb || !state.profile) return notificationPrefs;
  try {
    const { data, error } = await sb.from("notification_preferences")
      .select("*").eq("profile_id", state.profile.id).maybeSingle();
    if (error) throw error;
    if (data) {
      NOTIFICATION_CATEGORIES.forEach((key) => {
        const cols = NOTIFICATION_CATEGORY_COLUMNS[key] || [];
        const vals = cols.map((c) => data[c]).filter((v) => typeof v === "boolean");
        if (vals.length) notificationPrefs[key] = vals.some(Boolean);
      });
    }
  } catch (error) {
    console.warn("Preferenze notifiche non caricate", error);
    const note = $("#notif-prefs-note");
    if (note) {
      note.textContent = "Preferenze non ancora disponibili dal server: valgono le impostazioni mostrate, riprova più tardi per modificarle.";
      note.hidden = false;
    }
  }
  notificationPrefsLoaded = true;
  return notificationPrefs;
}
async function saveNotificationPreference(toggle) {
  const key = toggle.dataset.notifPref;
  if (!NOTIFICATION_CATEGORIES.includes(key) || !state.profile) return;
  const value = toggle.checked;
  const previous = notificationPrefs ? notificationPrefs[key] : !value;
  toggle.disabled = true;
  try {
    const patch = {};
    (NOTIFICATION_CATEGORY_COLUMNS[key] || []).forEach((c) => { patch[c] = value; });
    const { error } = await sb.rpc("notification_preferences_update", { p_prefs: patch });
    if (error) throw error;
    if (!notificationPrefs) notificationPrefs = defaultNotificationPrefs();
    notificationPrefs[key] = value;
    toast("Preferenza salvata.", "success");
  } catch (error) {
    console.warn(error);
    toggle.checked = previous;
    toast(friendlyError(error, "Preferenza non salvata. Riprova."), "error");
  } finally {
    toggle.disabled = false;
  }
}
async function renderNotificationsPage() {
  renderInstallAppButtons();
  if (PAGE !== "notifications") return;
  const statusEl = $("#notif-permission-status");
  if (!statusEl) return;
  const dot = $("#notif-status-dot");
  const note = $("#notif-status-note");
  const enableBtn = $("#notif-enable-button");
  const disableBtn = $("#notif-disable-button");
  const testBtn = $("#notif-test-button");
  const installBtn = $("#notif-install-button");
  const installNote = $("#notif-install-note");
  const vapidWarning = $("#notif-vapid-warning");
  const unsupportedWarning = $("#notif-unsupported-warning");
  const hasVapid = Boolean(vapidPublicKey());
  const supported = pushSupported();
  if (vapidWarning) vapidWarning.hidden = hasVapid;
  if (unsupportedWarning) unsupportedWarning.hidden = supported;
  if (installBtn) installBtn.hidden = isStandaloneApp();
  if (installNote) {
    if (isStandaloneApp()) {
      installNote.textContent = "Stai usando l’app installata: perfetto per ricevere le notifiche.";
      installNote.hidden = false;
    } else if (isIosDevice()) {
      installNote.textContent = "Su iPhone le notifiche funzionano solo dall’app aggiunta alla schermata Home (iOS 16.4+): segui la guida qui sotto.";
      installNote.hidden = false;
    } else installNote.hidden = true;
  }
  const subscription = supported ? await currentPushSubscription() : null;
  const permission = supported ? Notification.permission : "unsupported";
  let status = "";
  let dotClass = "";
  let noteText = "Le notifiche si attivano per singolo telefono/browser: se cambi dispositivo, attivarle di nuovo da qui.";
  if (!hasVapid) {
    status = "Notifiche in attivazione";
    dotClass = "is-wait";
    noteText = "Il servizio di invio non è ancora attivo. Installa l’app e scegli le preferenze: appena sarà pronto basterà toccare Attiva notifiche.";
  } else if (!supported) {
    status = "Non supportate su questo browser";
    dotClass = "is-off";
    noteText = isIosDevice()
      ? "Installa l’app nella schermata Home e aprila da lì, poi torna in questa pagina."
      : "Prova con Chrome aggiornato su Android o un browser desktop recente.";
  } else if (subscription && permission === "granted") {
    status = "Attive su questo dispositivo";
    dotClass = "is-on";
    noteText = "Riceverai gli avvisi scelti qui sotto, incluso l’avviso 10 minuti prima dell’asta.";
  } else if (permission === "denied") {
    status = "Bloccate nelle impostazioni";
    dotClass = "is-off";
    noteText = "Hai negato il permesso: riattivalo dalle impostazioni di notifiche del telefono/browser per questo sito/app, poi torna qui.";
  } else {
    status = "Non ancora attive su questo dispositivo";
    dotClass = "is-wait";
  }
  statusEl.textContent = status;
  if (dot) dot.className = "notif-status-dot" + (dotClass ? " " + dotClass : "");
  if (note) note.textContent = noteText;
  const isActive = Boolean(subscription && permission === "granted");
  if (enableBtn) {
    enableBtn.hidden = isActive;
    enableBtn.disabled = !hasVapid || !supported || permission === "denied";
    enableBtn.textContent = hasVapid ? "Attiva notifiche" : "Attiva notifiche (in attivazione)";
  }
  if (disableBtn) disableBtn.hidden = !isActive;
  if (testBtn) testBtn.hidden = !isActive;
  if (notificationPrefsLoaded && notificationPrefs) {
    $$("[data-notif-pref]").forEach((toggle) => {
      toggle.checked = notificationPrefs[toggle.dataset.notifPref] !== false;
    });
  }
}
async function initNotificationsPage() {
  await loadNotificationPreferences();
  await renderNotificationsPage();
}

/* Proposta notifiche al primo accesso in Home: mai richiesta permesso
   automatica (iOS richiede un tocco), "Più tardi" vale solo per questa
   sessione e la proposta torna al prossimo accesso finché non attive. */
let notificationPromptShown = false;
function notificationPromptDismissedKey() {
  return "fanta-notif-prompt-later-" + (state.profile ? state.profile.id : "guest");
}
function closeNotificationPrompt(later) {
  const modal = $("#notif-prompt-modal");
  if (modal) modal.hidden = true;
  if (later) {
    try { sessionStorage.setItem(notificationPromptDismissedKey(), "1"); } catch (_) {}
  }
}
async function maybeShowNotificationPrompt() {
  if (PAGE !== "dashboard" || !state.profile || notificationPromptShown) return;
  try {
    if (sessionStorage.getItem(notificationPromptDismissedKey()) === "1") return;
  } catch (_) {}
  const iosNeedsInstall = isIosDevice() && !isStandaloneApp();
  if (!iosNeedsInstall) {
    if (!vapidPublicKey() || !pushSupported()) return;
    const subscription = await currentPushSubscription();
    if (subscription && Notification.permission === "granted") return;
  }
  notificationPromptShown = true;
  let modal = $("#notif-prompt-modal");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "notif-prompt-modal";
    modal.className = "install-help-backdrop notif-prompt-backdrop";
    modal.innerHTML = `
      <section class="install-help-card notif-prompt-card" role="dialog" aria-modal="true"
        aria-labelledby="notif-prompt-title">
        <p class="eyebrow">🔔 Non perdere le aste</p>
        <h3 id="notif-prompt-title">Attiva le notifiche</h3>
        <div id="notif-prompt-body"></div>
        <p id="notif-prompt-status" class="notif-prompt-status" role="status" aria-live="polite" hidden></p>
        <button class="btn btn-primary notif-prompt-main" type="button"
          id="notif-prompt-main-button">Attiva notifiche</button>
        <button class="notif-prompt-later" type="button"
          id="notif-prompt-later-button">Più tardi</button>
      </section>`;
    document.body.appendChild(modal);
    modal.querySelector("#notif-prompt-later-button")
      .addEventListener("click", () => closeNotificationPrompt(true));
  }
  const body = modal.querySelector("#notif-prompt-body");
  const mainButton = modal.querySelector("#notif-prompt-main-button");
  const permission = pushSupported() ? Notification.permission : "unsupported";
  if (iosNeedsInstall) {
    body.innerHTML = `<p>Su iPhone le notifiche arrivano solo dall’app installata:
      installala nella schermata Home e aprila da lì, poi attiva le notifiche
      per ricevere l’avviso <strong>10 minuti prima dell’asta</strong>,
      i rilanci che ti superano e gli acquisti diretti disponibili.</p>`;
    mainButton.textContent = "Installa app";
    mainButton.onclick = async () => {
      closeNotificationPrompt(true);
      await promptInstallApp();
    };
  } else if (permission === "denied") {
    body.innerHTML = `<p>Le notifiche risultano <strong>bloccate</strong> per
      questa app. Per riattivarle: apri <strong>Impostazioni → Notifiche →
      Portale Interattivo FANTA CASTRONUOVO</strong> e consenti le notifiche,
      poi riapri l’app e tocca Attiva notifiche.</p>
      <p>Ti avvisano 10 minuti prima dell’asta, se qualcuno ti supera e
      quando un acquisto diretto è disponibile per te.</p>`;
    mainButton.textContent = "Ho capito";
    mainButton.onclick = () => closeNotificationPrompt(true);
  } else {
    body.innerHTML = `<p>Con le notifiche attive ricevi subito:</p>
      <ul class="notif-prompt-reasons">
        <li>⏰ avviso <strong>10 minuti prima dell’asta</strong>;</li>
        <li>🔥 avviso se qualcuno <strong>ti supera con un rilancio</strong>;</li>
        <li>👀 nuovi interessi sui giocatori che segui;</li>
        <li>💰 <strong>acquisto diretto disponibile</strong> per la tua società.</li>
      </ul>`;
    mainButton.textContent = "Attiva notifiche";
    mainButton.onclick = async () => {
      const status = modal.querySelector("#notif-prompt-status");
      const laterButton = modal.querySelector("#notif-prompt-later-button");
      mainButton.disabled = true;
      mainButton.textContent = "Attivazione in corso…";
      if (status) {
        status.hidden = false;
        status.className = "notif-prompt-status";
        status.textContent = "Consenti le notifiche nella finestra del telefono…";
      }
      try {
        const result = await enablePushNotifications();
        const permission = result && result.permission
          ? result.permission
          : (pushSupported() ? Notification.permission : "unsupported");
        if (permission === "granted") {
          /* Permesso concesso: chiudi sempre, anche se iscrizione/RPC
             sono lente o fallite; l'eventuale errore è già nel toast
             visibile dopo la chiusura e la sync riprova al prossimo accesso. */
          closeNotificationPrompt(false);
          return;
        }
        if (status) {
          status.hidden = false;
          status.className = "notif-prompt-status is-error";
          status.textContent = (result && result.message) ||
            "Attivazione non riuscita. Riprova, oppure tocca Più tardi.";
        }
        mainButton.textContent = permission === "denied" ? "Ho capito" : "Riprova";
        if (permission === "denied") {
          mainButton.onclick = () => closeNotificationPrompt(true);
        }
        if (laterButton) laterButton.focus();
      } catch (error) {
        console.warn(error);
        if (pushSupported() && Notification.permission === "granted") {
          closeNotificationPrompt(false);
          toast("Permesso concesso, ma attivazione da completare dalla sezione Notifiche.", "error");
          return;
        }
        if (status) {
          status.hidden = false;
          status.className = "notif-prompt-status is-error";
          status.textContent = "Attivazione non riuscita. Riprova, oppure tocca Più tardi.";
        }
        mainButton.textContent = "Riprova";
      } finally {
        mainButton.disabled = false;
        if (!modal.hidden && mainButton.textContent === "Attivazione in corso…") {
          mainButton.textContent = "Attiva notifiche";
        }
      }
    };
  }
  modal.hidden = false;
  mainButton.focus();
}

function bindEvents() {
  on("#notif-enable-button", "click", enablePushNotifications);
  on("#notif-disable-button", "click", disablePushNotifications);
  on("#notif-test-button", "click", sendTestNotification);
  on("#notif-install-button", "click", promptInstallApp);
  $$("[data-install-app]").forEach((button) =>
    button.addEventListener("click", promptInstallApp));
  renderInstallAppButtons();
  $$("[data-notif-pref]").forEach((toggle) =>
    toggle.addEventListener("change", () => saveNotificationPreference(toggle)));
  on("#login-form", "submit", handleLogin);
  on("#login-username", "input", clearLoginError);
  on("#login-password", "input", clearLoginError);
  on("#logout-button", "click", handleLogout);
  $$(".btn-download-image").forEach((btn) => btn.addEventListener("click", () => downloadInterestsImage()));
  $$(".btn-download-auctions-image").forEach((btn) => btn.addEventListener("click", () => downloadAuctionsImage()));
  $$('a[href="dashboard.html"]').forEach((link) => { link.href = HOME_URL; });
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
    } else if (action === "direct-purchase") {
      event.stopPropagation();
      handleDirectPurchase(playerId, actionEl);
    } else if (action === "choose-auction-release") {
      handleChooseAuctionRelease(actionEl.dataset.auctionId);
    } else if (action === "revoke-direct-purchase") {
      event.stopPropagation();
      handleDirectPurchaseRevoke(actionEl.dataset.purchaseId);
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
      const installHelp = $("#install-help-modal");
      if (installHelp && !installHelp.hidden) closeInstallHelp();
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
  on("#roster-csv-file", "change", handleRosterCsvImport);
  on("#trade-sync-button", "click", handleTradeFactorsSync);
  on("#fantasy-stats-csv-file", "change", handleAssistedFantasyStatsImport);
  on("#availability-player", "change", fillAvailabilityForm);
  on("#availability-form", "submit", handleAvailabilitySave);
  $$("[data-comparator-status]").forEach((btn) => btn.addEventListener("click", () => {
    state.comparatorStatus = btn.dataset.comparatorStatus; renderComparator();
  }));
  $$("[data-comparator-role]").forEach((btn) => btn.addEventListener("click", () => {
    state.comparatorRole = btn.dataset.comparatorRole; renderComparator();
  }));
  on("#comparator-search-a", "input", (e) => { state.comparatorSearchA = e.target.value; renderComparator(); });
  on("#comparator-search-b", "input", (e) => { state.comparatorSearchB = e.target.value; renderComparator(); });
  on("#comparator-player-a", "change", (e) => { state.comparatorA = e.target.value; renderComparator(); });
  on("#comparator-player-b", "change", (e) => { state.comparatorB = e.target.value; renderComparator(); });
  on("#comparator-swap-button", "click", () => {
    const oldA = state.comparatorA; state.comparatorA = state.comparatorB; state.comparatorB = oldA;
    renderComparator();
  });
  on("#comparator-reset-button", "click", () => {
    state.comparatorStatus = "ALL"; state.comparatorRole = "ALL";
    state.comparatorSearchA = ""; state.comparatorSearchB = "";
    const searchA = $("#comparator-search-a"); if (searchA) searchA.value = "";
    const searchB = $("#comparator-search-b"); if (searchB) searchB.value = "";
    const defaults = comparatorDefaultKeys(comparatorEntries());
    state.comparatorA = defaults.a; state.comparatorB = defaults.b;
    renderComparator();
  });
  on("#comparator-copy-button", "click", copyComparatorSummary);
  on("#analysis-team-select", "change", renderAnalisiSquadra);
  $$("[data-fantametric-download]").forEach((button) => button.addEventListener("click", () => downloadFantametricRoster(button.dataset.fantametricDownload)));
  $$("[data-fantametric-league-download]").forEach((button) => button.addEventListener("click", () => downloadFantametricLeague(button.dataset.fantametricLeagueDownload)));
  on("#trade-team-a", "change", handleTradeTeamChange);
  on("#trade-team-b", "change", handleTradeTeamChange);
  on("#trade-candidates", "click", (event) => {
    const button = event.target.closest("[data-trade-candidate]");
    if (button) prefillTradeCandidate(button.dataset.tradeCandidate);
  });
  on("#trade-add-a", "click", () => { addTradeRow("a"); updateTradeResult(); });
  on("#trade-add-b", "click", () => { addTradeRow("b"); updateTradeResult(); });
  on("#trade-credits-a", "input", updateTradeResult);
  on("#trade-credits-b", "input", updateTradeResult);
  on("#trade-reset-button", "click", resetTradeAll);
  on("#trade-reset-button-2", "click", resetTradeAll);
  on("#trade-copy-button", "click", copyTradeSummary);
  on("#trade-evaluate-button", "click", () => {
    updateTradeResult();
    const result = state.lastTradeResult;
    if (result && result.errors.length) {
      toast("Completa prima lo scambio: " + result.errors[0], "error");
    } else if (result) {
      toast(simpleTradeVerdict(result) + ".", "success");
      const card = $("#trade-result-card");
      if (card) card.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
  on("#purchase-team-selector", "change", (e) => {
    state.purchaseTeamId = e.target.value;
    renderPurchases();
  });
  on("#completed-team-filter", "change", (e) => {
    state.completedTeamFilter = e.target.value;
    renderPurchases();
  });
  on("#completed-type-filter", "change", (e) => {
    state.completedTypeFilter = e.target.value;
    renderPurchases();
  });
  on("#purchase-limit-form", "submit", handlePurchaseLimitSave);
  on("#auction-auto-toggle", "click", handleAutoAuctionsToggle);
  on("#admin-auto-auctions-toggle", "click", handleAutoAuctionsToggle);
  on("#auction-refresh-button", "click", async () => {
    await auctionHeartbeat();
    try { await loadAll(); toast("Aste aggiornate.", "success"); }
    catch (error) { toast(friendlyError(error), "error"); }
  });
  on("#auction-player-select", "change", renderAuctionScheduleForm);
  on("#auction-schedule-form", "submit", async (event) => {
    event.preventDefault();
    const playerId = $("#auction-player-select").value;
    const when = $("#auction-schedule-at").value;
    if (!playerId || !when) { toast("Scegli giocatore, data e ora.", "error"); return; }
    const result = await auctionRpc("auction_schedule", {
      p_player_id: playerId, p_scheduled_at: new Date(when).toISOString()
    }, "Asta programmata con le società interessate.");
    if (result) event.target.reset();
  });
  document.addEventListener("click", (event) => {
    const actionEl = event.target.closest("[data-auction-action]");
    if (actionEl) handleAuctionAction(actionEl);
  });
  on("#refresh-logs-button", "click", async () => {
    setLoading(true, "Aggiornamento registro…");
    try { await loadAll(); toast("Registro aggiornato.", "success"); }
    catch (error) { toast(friendlyError(error), "error"); }
    finally { setLoading(false); }
  });
}

/* ---------- Avvio ---------- */
async function init() {
  registerServiceWorker();
  bindEvents();
  clearLoginError();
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
      window.location.replace("index.html?v=52");
    }
  } catch (error) {
    console.warn(error);
    const invalidSession = /cannot coerce the result to a single json object|no rows returned|nome società o password non corretti|account disattivato/i
      .test((error && error.message) || "") || (error && error.code === "PGRST116");
    if (invalidSession && state.user) {
      try { await sb.auth.signOut(); } catch (_) {}
      state.user = null; state.profile = null;
    }
    if (PAGE !== "login") { window.location.replace("index.html?v=52"); return; }
    const le = $("#login-error");
    if (le && invalidSession) {
      le.textContent = friendlyError(error, "Nome società o password non corretti.");
      le.hidden = false;
    } else clearLoginError();
  } finally { setLoading(false); }
}
document.addEventListener("DOMContentLoaded", init);
