"use strict";
/* Test Node: node tests/trade-model.test.js */
const assert = require("assert");
const model = require("../trade-model.js");
const snap = require("../data/trade-factors.json");
const byName = {};
snap.players.forEach((p) => { byName[p.roster_name] = p; });
const est = (name, cost, role, avOverride) => model.estimatePlayerValue({
  cost, role, factor: byName[name],
  availability: avOverride || byName[name].availability, remainingRounds: 23
});
let n = 0; const ok = (cond, msg) => { assert(cond, msg); n++; console.log("ok -", msg); };

// Copertura matching snapshot
ok(snap.players.length === 200, "snapshot 200 giocatori");
ok(snap.players.filter((p) => !p.stats_present).length === 5, "5 zero-minuti noti, identita' abbinata");
ok(snap.players.every((p) => p.club), "club presente per tutti i 200");

// Non abbinato: valore = costo
const un = model.estimatePlayerValue({ cost: 37, role: "A", factor: null });
ok(un.value === 37 && !un.matched, "non abbinato: valore=costo, badge");

// Esempio reale Ramos G. vs Pulisic
const ramos = est("Ramos G.", 106, "A"), pulisic = est("Pulisic", 40, "C");
console.log("Ramos G.", ramos.value, "Pulisic", pulisic.value, "conguaglio", Math.abs(ramos.value - pulisic.value));
ok(ramos.value > pulisic.value, "Ramos G. stimato sopra Pulisic");
ok(ramos.value < 106, "Ramos G. sotto il costo (3 gol, rendimento sotto attese)");

// Infortunato/squalificato reale in rosa
const comuzzo = est("Comuzzo", 4, "D");
const comuzzoOk = est("Comuzzo", 4, "D", { status: "ok", missed_rounds: 0, risk_level: "dati_insufficienti" });
ok(comuzzo.value >= comuzzoOk.value - 1, "squalifica 1 giornata: impatto minimo");
const locatelli = est("Locatelli", 1, "C");
ok(byName["Locatelli"].availability.risk_level === "alto", "Locatelli rischio ALTO con evidenza");
ok(locatelli.availabilityMultiplier < 0.65, "out lungo: penalita' forte disponibilita'");

// Forte con infortunio breve non crolla
const rab = est("Rabiot", 93, "C");
const rabOk = est("Rabiot", 93, "C", { status: "ok", missed_rounds: 0, risk_level: "dati_insufficienti" });
ok(rab.value >= rabOk.value * 0.9, "infortunio breve (1 giornata): niente crollo");

// Exploit pochi minuti non esplode (shrinkage)
const exploit = model.estimatePlayerValue({ cost: 1, role: "A", remainingRounds: 23,
  factor: { mp: 2, starts: 0, minutes: 60, goals: 2, assists: 0, yellow: 0, red: 0,
    team_ga_pg: 1.3, rest_ease: 0, next_ease: 0, stats_present: true },
  availability: { status: "ok", missed_rounds: 0, risk_level: "dati_insufficienti" } });
ok(exploit.value < 25, "exploit 60 minuti/2 gol: valore contenuto (" + exploit.value + ")");

// Calendario facile/difficile limitato
const base = { mp: 15, starts: 15, minutes: 1300, goals: 5, assists: 3, yellow: 1, red: 0,
  team_ga_pg: 1.2, stats_present: true };
const easy = model.estimatePlayerValue({ cost: 50, role: "A", remainingRounds: 23,
  factor: { ...base, rest_ease: 1, next_ease: 1 },
  availability: { status: "ok", missed_rounds: 0, risk_level: "basso" } });
const hard = model.estimatePlayerValue({ cost: 50, role: "A", remainingRounds: 23,
  factor: { ...base, rest_ease: -1, next_ease: -1 },
  availability: { status: "ok", missed_rounds: 0, risk_level: "basso" } });
ok(easy.value > hard.value && easy.value / hard.value < 1.2,
  "calendario: effetto presente ma limitato (" + hard.value + " vs " + easy.value + ")");

// Out stagione finita penalizzato forte
const seasonOut = est("Rabiot", 93, "C",
  { status: "out", missed_rounds: 23, return_label: "stagione finita", risk_level: "alto", risk_note: "test" });
ok(seasonOut.value < rabOk.value * 0.3, "out fino a fine stagione: penalita' forte");

// Rischio alto: fascia piu' larga
const rabAlto = est("Rabiot", 93, "C", { status: "ok", missed_rounds: 0, risk_level: "alto", risk_note: "test" });
ok((rabAlto.rangeHigh - rabAlto.rangeLow) / rabAlto.value > 0.3,
  "rischio alto: fascia confidenza piu' larga");

// Schierabilita' privata: rosa sintetica forte vs rosa decimata
const mk = (role, starts, status) => ({ role,
  factor: { mp: 15, starts, minutes: starts * 85, goals: 2, assists: 1, yellow: 1, red: 0,
    clean_sheets: 5, saves: 40, goals_against: 12, team_ga_pg: 1.1, stats_present: true },
  availability: { status: status || "ok", missed_rounds: 0, risk_level: "basso" } });
const strong = [mk("P",15),...Array(8).fill(mk("D",14)),...Array(8).fill(mk("C",14)),...Array(6).fill(mk("A",14))];
const weak = strong.map((p,i)=> i%2 ? mk(p.role,2,"out") : mk(p.role,3));
const idxStrong = model.schierabilitaIndex(strong), idxWeak = model.schierabilitaIndex(weak);
console.log("indice forte", idxStrong.index, idxStrong.semaphore, idxStrong.module,
  "| indice debole", idxWeak.index, idxWeak.semaphore);
ok(idxStrong.index >= 75 && idxStrong.semaphore === "verde", "rosa forte: semaforo verde");
ok(idxWeak.index < idxStrong.index, "rosa decimata: indice piu' basso");
ok(model.starterProbability({ override: "ballottaggio" }) === 0.55, "override ballottaggio 55%");
ok(model.starterProbability({ availability: { status: "out" } }) === 0, "out: probabilita' 0");

// Consigli privati "Chi potresti scambiare": max 5, prudenza su stop brevi
const candidateInputs = [
  { name: "CostosoDeludente", role: "A", cost: 100,
    factor: { mp: 15, starts: 14, minutes: 1200, goals: 1, assists: 0, yellow: 2, red: 0,
      team_ga_pg: 1.2, rest_ease: 0, next_ease: 0, stats_present: true },
    availability: { status: "ok", missed_rounds: 0, risk_level: "basso" } },
  { name: "StopBreve", role: "C", cost: 80,
    factor: { mp: 12, starts: 10, minutes: 850, goals: 2, assists: 2, yellow: 1, red: 0,
      team_ga_pg: 1.1, rest_ease: 0, next_ease: 0, stats_present: true },
    availability: { status: "out", missed_rounds: 1, risk_level: "dati_insufficienti" } },
  { name: "Economico", role: "D", cost: 1,
    factor: { mp: 15, starts: 2, minutes: 300, goals: 0, assists: 0, yellow: 1, red: 0,
      team_ga_pg: 1.5, rest_ease: 0, next_ease: 0, stats_present: true },
    availability: { status: "ok", missed_rounds: 0, risk_level: "basso" } }
];
const candidates = model.tradeCandidates(candidateInputs, 23);
ok(candidates.length <= 5, "consigli scambio: massimo 5");
ok(candidates.some((c) => c.name === "CostosoDeludente" && c.label === "Valuta uno scambio"),
  "costoso deludente: valuta uno scambio");
ok(candidates.some((c) => c.name === "StopBreve" && c.label === "Non svendere"),
  "stop breve: non svendere");
ok(!candidates.some((c) => c.name === "Economico"), "giocatore economico escluso dai consigli");

// Indice personale + miglior undici
const strongPlayer = model.playerSchierabilita({ name: "Titolare", role: "A",
  factor: { mp: 15, starts: 15, minutes: 1300, goals: 8, assists: 3, yellow: 1, red: 0, next_ease: 0 },
  availability: { status: "ok", risk_level: "basso" } });
ok(strongPlayer.index >= 75 && strongPlayer.semaphore === "verde", "titolare forte: indice personale verde");
const outPlayer = model.playerSchierabilita({ name: "Fuori", role: "A",
  factor: { mp: 15, starts: 15, minutes: 1300, goals: 8, assists: 3, yellow: 1, red: 0 },
  availability: { status: "out", risk_level: "alto" } });
ok(outPlayer.index < 50 && outPlayer.semaphore === "rosso", "indisponibile: indice personale rosso");
const mkPlayer = (name, role, starts, status) => ({ name, role,
  factor: { mp: 15, starts, minutes: starts * 85, goals: role === "A" ? 4 : 1, assists: 1,
    yellow: 1, red: 0, clean_sheets: 5, saves: 40, goals_against: 12, next_ease: 0 },
  availability: { status: status || "ok", risk_level: "basso" } });
const squad = [mkPlayer("P1","P",15), mkPlayer("P2","P",2),
  ...[1,2,3,4,5,6,7,8].map((i) => mkPlayer("D"+i,"D", i === 1 ? 15 : 10, i === 1 ? "out" : "ok")),
  ...[1,2,3,4,5,6,7,8].map((i) => mkPlayer("C"+i,"C",12)),
  ...[1,2,3,4,5,6].map((i) => mkPlayer("A"+i,"A",12))];
const best = model.bestLineup(squad);
ok(best.xi.length === 11, "miglior undici: 11 giocatori");
ok(!best.xi.some((x) => x.player.name === "D1"), "miglior undici: indisponibile evitato con alternative");
ok(best.xi.filter((x) => x.role === "P").length === 1, "miglior undici: 1 portiere");

// Conguaglio cappato ai crediti disponibili (attuali + 100 gennaio)
const capped = model.creditAdjustment({ theoretical: 38, available: 120, alreadyGives: 0, alreadyReceives: 0 });
ok(capped.feasible && capped.payable === 38 && capped.residualAfter === 82, "conguaglio pagabile entro disponibilita'");
const short = model.creditAdjustment({ theoretical: 38, available: 110, alreadyGives: 90, alreadyReceives: 0 });
ok(!short.feasible && short.payable === 20 && short.shortfall === 18, "conguaglio cappato: massimo pagabile e sbilancio");
const unknown = model.creditAdjustment({ theoretical: 38, available: null });
ok(!unknown.known && unknown.payable === 38, "crediti non caricati: conguaglio solo teorico");
// Caso reale 15/12/2026 post-sync: LUKANIA da' Mendy P. stimato 11,
// riceve Martinez L. 132 + Varela G. 95 = 227; teorico 216 > 182 disponibili.
const realCap = model.creditAdjustment({ theoretical: 216, available: 182, alreadyGives: 0, alreadyReceives: 0 });
ok(!realCap.feasible && realCap.payable === 182 && realCap.shortfall === 34 && realCap.residualAfter === 0,
  "caso reale cap: Mendy P. vs Martinez L.+Varela G., pagabile 182, sbilancio 34, residuo pagatore 0");

// Regressione McTominay/top player: matching Scott McTominay Napoli C,
// costo 94, 12 presenze, 11 titolarita', 985 minuti, 4 gol, disponibile,
// rischio basso, stimato 51. Non deve uscire come "Valuta uno scambio".
const mcFactor = byName["McTominay"];
const mcEst = est("McTominay", 94, "C");
console.log("McTominay", mcFactor.matched_name, mcFactor.club, "costo 94 stimato", mcEst.value,
  "perf", mcEst.perfIndex.toFixed(2), "playing", mcEst.playing.toFixed(2));
ok(mcFactor.matched_name === "Scott McTominay" && mcFactor.club === "Napoli", "McTominay matching corretto Napoli");
ok(mcEst.value === 51, "McTominay valore stimato audit 51 (costo estremo, formula invariata)");
const mcCandidates = model.tradeCandidates([
  { name: "McTominay", role: "C", cost: 94, factor: mcFactor, availability: mcFactor.availability },
  ...candidateInputs
], 23);
ok(!mcCandidates.some((c) => c.name === "McTominay"),
  "McTominay top player escluso dai consigli scambio");
const solidTop = model.tradeCandidates([{
  name: "TopSolido", role: "A", cost: 132,
  factor: { mp: 14, starts: 13, minutes: 1041, goals: 3, assists: 0, yellow: 0, red: 0,
    team_ga_pg: 1.07, rest_ease: 0, next_ease: 0, stats_present: true },
  availability: { status: "ok", missed_rounds: 0, risk_level: "basso" }
}], 23);
ok(!solidTop.some((c) => c.label === "Valuta uno scambio"),
  "titolare solido costoso: mai Valuta uno scambio senza motivo forte");
// Fantamedia assistita: se caricata, alza il rendimento stimato; assente, invariato.
const mcFantasy = model.estimatePlayerValue({ cost: 94, role: "C", remainingRounds: 23,
  factor: { ...mcFactor, fantamedia: 7.4, media_voto: 6.6 },
  availability: mcFactor.availability });
ok(mcFantasy.value > mcEst.value, "fantamedia/media voto assistite incidono sul valore stimato");

console.log("\n" + n + " test superati");
