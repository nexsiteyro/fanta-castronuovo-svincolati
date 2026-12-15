"use strict";
/* FANTA CASTRONUOVO - Modello Valutatore scambi v2 (rest of season).
   Funzioni pure, senza DOM: usate da script.js e dai test Node.
   Stima orientata al valore fino a fine stagione:
   - valore stagionale = 45% costo acquisto + 55% valore rendimento stagionale
     (minuti/titolarita' attesi + produzione, con shrinkage per pochi minuti)
   - disponibilita': penalita' proporzionata alle giornate residue perse
   - rischio infortuni: alto -6%, moderato -3% (solo con evidenze)
   - fantamedia/media voto, se caricate lecitamente dal Super Admin,
     correggono il rendimento stimato; assenti = nessun effetto inventato
   - calendario residuo: max +/-5%; prossime 5 partite: max +/-3,5%
   Nessuna fantamedia ufficiale: e' un rendimento stimato da dati fattuali. */
(function (global) {
  var ROLE_CAP = { P: 60, D: 80, C: 125, A: 230 };
  var ROLE_PRIOR_GA90 = { P: 0, D: 0.12, C: 0.3, A: 0.45 };
  var ROLE_PROD_CAP = { D: 0.35, C: 0.75, A: 0.9 };
  var PLAYED_ROUNDS = 15;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function performanceIndex(role, f) {
    var minutes = Number(f.minutes || 0);
    var starts = Number(f.starts || 0);
    var mp = Number(f.mp || 0);
    var minShare = clamp(minutes / (PLAYED_ROUNDS * 90), 0, 1);
    var startShare = clamp(starts / PLAYED_ROUNDS, 0, 1);
    var seasonPlaying = 0.65 * minShare + 0.35 * startShare;
    /* Minuti attesi da qui a fine stagione: la quota stagionale pesa di
       piu', ma il ruolo quando ha giocato (titolare/minuti a presenza)
       corregge chi e' rientrato da un'assenza. Con <5 presenze niente
       correzione: campione troppo piccolo. */
    var playing = seasonPlaying;
    if (mp >= 5) {
      var roleWhenPlayed = 0.6 * clamp((minutes / mp) / 90, 0, 1) +
        0.4 * clamp(starts / mp, 0, 1);
      playing = 0.6 * seasonPlaying + 0.4 * roleWhenPlayed;
    }
    var prod;
    if (role === "P") {
      var csRate = mp > 0 ? Number(f.clean_sheets || 0) / mp : 0;
      var csShrunk = (Number(f.clean_sheets || 0) + 1) / (mp + 4);
      var shots = Number(f.saves || 0) + Number(f.goals_against || 0);
      var savePct = shots > 0 ? Number(f.saves || 0) / shots : 0.68;
      prod = 0.55 * clamp(csShrunk / 0.5, 0, 1) +
        0.45 * clamp((savePct - 0.55) / 0.3, 0, 1);
      void csRate;
    } else {
      var nineties = minutes / 90;
      var ga = Number(f.goals || 0) + Number(f.assists || 0);
      var prior = ROLE_PRIOR_GA90[role] || 0.2;
      /* Shrinkage: con pochi minuti la produzione per90 torna verso la
         media di ruolo, cosi' un exploit breve non fa esplodere il valore. */
      var ga90 = (ga + prior * 4) / (nineties + 4);
      var prodScore = clamp(ga90 / (ROLE_PROD_CAP[role] || 0.6), 0, 1);
      if (role === "D") {
        var teamDef = clamp(1 - Number(f.team_ga_pg || 1.3) / 2.2, 0, 1);
        prod = 0.6 * prodScore + 0.4 * teamDef;
      } else {
        prod = prodScore;
      }
    }
    /* Fantamedia/media voto assistite (nullable): se presenti, il
       rendimento reale pesa nella produzione senza sostituire minuti,
       titolarita' e gol/assist osservati. */
    var fantasyScores = [];
    if (f.fantamedia !== null && f.fantamedia !== undefined && Number.isFinite(Number(f.fantamedia))) {
      fantasyScores.push(clamp((Number(f.fantamedia) - 5.5) / 2.8, 0, 1));
    }
    if (f.media_voto !== null && f.media_voto !== undefined && Number.isFinite(Number(f.media_voto))) {
      fantasyScores.push(clamp((Number(f.media_voto) - 5.2) / 1.9, 0, 1));
    }
    if (fantasyScores.length) {
      var fantasyScore = fantasyScores.reduce(function (a, b) { return a + b; }, 0) / fantasyScores.length;
      prod = 0.55 * prod + 0.45 * fantasyScore;
    }
    var nineties2 = Math.max(minutes / 90, 0.5);
    var cardPenalty = clamp(
      (Number(f.yellow || 0) + 3 * Number(f.red || 0)) / nineties2 * 0.03, 0, 0.06);
    return {
      index: clamp(0.55 * playing + 0.45 * prod - cardPenalty, 0.02, 0.98),
      playing: playing, prod: prod, cardPenalty: cardPenalty,
      minShare: minShare, startShare: startShare
    };
  }

  function availabilityMultiplier(av, remainingRounds) {
    if (!av || av.status === "ok") return 1;
    var missed = clamp(Number(av.missed_rounds || 0), 0, remainingRounds);
    var uncertainty = av.status === "dubbio" ? 0.015
      : (av.return_label && /indefinito/i.test(av.return_label) ? 0.05 : 0.01);
    if (av.status === "squalificato") uncertainty = 0;
    return clamp(1 - 0.85 * (missed / remainingRounds) - uncertainty, 0.12, 1);
  }

  function riskMultiplier(av) {
    if (!av) return 1;
    if (av.risk_level === "alto") return 0.94;
    if (av.risk_level === "moderato") return 0.97;
    return 1;
  }

  /* input: {cost, role, factor|null, availability|null, remainingRounds}
     factor null = dati attuali non abbinati: valore = costo, nessun fattore. */
  function estimatePlayerValue(input) {
    var cost = Math.max(0, Number(input.cost || 0));
    var role = input.role;
    var remaining = Number(input.remainingRounds || 23);
    if (!input.factor) {
      return {
        matched: false, value: Math.round(cost), cost: cost,
        rangeLow: Math.round(cost * 0.85), rangeHigh: Math.round(cost * 1.15),
        confidence: "bassa", warnings: ["Dati attuali non abbinati: valore = costo acquisto"]
      };
    }
    var f = input.factor;
    var av = input.availability || f.availability || null;
    var perf = performanceIndex(role, f);
    var cap = ROLE_CAP[role] || 100;
    var perfValue = 1 + (cap - 1) * Math.pow(perf.index, 4.6);
    var seasonValue = 0.45 * cost + 0.55 * perfValue;
    var avMult = availabilityMultiplier(av, remaining);
    var riskMult = riskMultiplier(av);
    var restCalMult = 1 + clamp(Number(f.rest_ease || 0), -1, 1) * 0.05;
    var nextCalMult = 1 + clamp(Number(f.next_ease || 0), -1, 1) * 0.035;
    var raw = seasonValue * avMult * riskMult * restCalMult * nextCalMult;
    var value = Math.max(1, Math.round(raw));
    var spread = 0.1;
    if (Number(f.minutes || 0) < 450) spread = 0.16;
    if (av && av.risk_level === "alto") spread = Math.max(spread, 0.18);
    else if (av && av.risk_level === "moderato") spread = Math.max(spread, 0.14);
    var warnings = [];
    if (av && av.status === "out") warnings.push("OUT" + (av.return_label ? " — rientro stimato: " + av.return_label : ""));
    if (av && av.status === "dubbio") warnings.push("In dubbio per la prossima giornata");
    if (av && av.status === "squalificato") warnings.push("Squalificato (impatto minimo sul valore di fine stagione)");
    if (av && av.risk_level === "alto") warnings.push("Rischio infortuni ALTO: " + (av.risk_note || ""));
    if (!f.stats_present) warnings.push("Zero minuti stagionali finora in Serie A");
    return {
      matched: true, value: value, cost: cost, role: role,
      perfIndex: perf.index, playing: perf.playing, prod: perf.prod,
      perfValue: perfValue, seasonValue: seasonValue,
      availabilityMultiplier: avMult, riskMultiplier: riskMult,
      restCalendarMultiplier: restCalMult, nextCalendarMultiplier: nextCalMult,
      rangeLow: Math.max(1, Math.round(value * (1 - spread))),
      rangeHigh: Math.round(value * (1 + spread)),
      confidence: spread <= 0.1 ? "media" : "bassa",
      warnings: warnings
    };
  }

  /* Probabili / schierabilita' (privato, prossima giornata).
     Probabilita' titolare: override Super Admin (da probabili ufficiali)
     oppure stima interna da titolarita' stagionale + disponibilita'. */
  function starterProbability(input) {
    var override = input.override;
    if (override === "titolare") return 0.9;
    if (override === "ballottaggio") return 0.55;
    if (override === "panchina") return 0.2;
    if (override === "indisponibile") return 0;
    var av = input.availability;
    if (av && (av.status === "out" || av.status === "squalificato")) return 0;
    if (av && av.status === "dubbio") return 0.45;
    var f = input.factor;
    if (!f) return 0.3;
    var p = clamp(0.08 + 0.85 * (Number(f.starts || 0) / PLAYED_ROUNDS), 0.05, 0.95);
    if (Number(f.mp || 0) > 0 && Number(f.minutes || 0) / Number(f.mp) < 45) p *= 0.8;
    return Math.round(p * 100) / 100;
  }
  function lineupCategory(prob) {
    if (prob <= 0) return "indisponibile";
    if (prob >= 0.65) return "titolare";
    if (prob >= 0.35) return "ballottaggio";
    return "panchina";
  }
  /* players: [{role, factor, availability, override}] rosa propria.
     Indice 0-100 = media del miglior undici schierabile (moduli reali)
     di 75% probabilita' titolare + 25% rendimento stagionale.
     Semaforo: rosso <50, giallo 50-74, verde >=75. */
  function schierabilitaIndex(players) {
    var scored = players.map(function (pl) {
      var prob = starterProbability(pl);
      var perf = pl.factor ? performanceIndex(pl.role, pl.factor).index : 0.3;
      return { player: pl, role: pl.role, prob: prob,
        category: lineupCategory(prob), score: 0.75 * prob + 0.25 * perf };
    });
    var modules = [[3,4,3],[3,5,2],[4,3,3],[4,4,2],[4,5,1],[5,3,2],[5,4,1]];
    var best = null;
    modules.forEach(function (mod) {
      var need = { P: 1, D: mod[0], C: mod[1], A: mod[2] };
      var xi = [];
      ["P","D","C","A"].forEach(function (role) {
        var pool = scored.filter(function (x) { return x.role === role; })
          .sort(function (a, b) { return b.score - a.score; });
        xi = xi.concat(pool.slice(0, need[role]));
      });
      var avg = xi.reduce(function (sum, x) { return sum + x.score; }, 0) / 11;
      if (!best || avg > best.avg) best = { module: mod.join("-"), xi: xi, avg: avg };
    });
    var index = Math.round(best.avg * 100);
    var counts = { titolare: 0, ballottaggio: 0, panchina: 0, indisponibile: 0 };
    scored.forEach(function (x) { counts[x.category]++; });
    return { index: index,
      semaphore: index >= 75 ? "verde" : index >= 50 ? "giallo" : "rosso",
      module: best.module, xi: best.xi, scored: scored, counts: counts };
  }


  /* Indice personale 0-100 per singolo giocatore della propria rosa.
     75% probabilita' titolare + 25% rendimento stagionale.
     Semaforo: rosso <50, giallo 50-74, verde >=75. */
  function playerSchierabilita(input) {
    var prob = starterProbability(input);
    var perf = input.factor ? performanceIndex(input.role, input.factor).index : 0.3;
    var index = Math.round(clamp(0.75 * prob + 0.25 * perf, 0, 1) * 100);
    var category = lineupCategory(prob);
    var av = input.availability || (input.factor && input.factor.availability) || null;
    var f = input.factor || null;
    var reason;
    if (category === "indisponibile") {
      reason = av && av.status === "squalificato" ? "Squalificato: non schierabile."
        : "Indisponibile: non schierabile.";
    } else if (category === "ballottaggio") {
      reason = "Ballottaggio: titolarita' incerta.";
    } else if (category === "panchina") {
      reason = "Panchina probabile: pochi minuti attesi.";
    } else if (av && av.risk_level === "alto") {
      reason = "Titolare probabile, ma rischio infortuni alto.";
    } else if (f && Number(f.next_ease || 0) < -0.35) {
      reason = "Titolare probabile, avversario difficile.";
    } else if (f && Number(f.next_ease || 0) > 0.35) {
      reason = "Titolare probabile, avversario favorevole.";
    } else {
      reason = "Titolare probabile e minuti solidi.";
    }
    return {
      player: input, role: input.role, prob: prob, perf: perf,
      index: index, category: category, reason: reason,
      semaphore: index >= 75 ? "verde" : index >= 50 ? "giallo" : "rosso"
    };
  }

  /* Miglior undici consigliato: moduli reali, indisponibili evitati se
     esistono alternative nello stesso ruolo. */
  function bestLineup(players) {
    var scored = (players || []).map(playerSchierabilita);
    var modules = [[3,4,3],[3,5,2],[4,3,3],[4,4,2],[4,5,1],[5,3,2],[5,4,1]];
    var rank = function (x) {
      return (x.category === "indisponibile" ? -1000 : 0) + x.index;
    };
    var best = null;
    modules.forEach(function (mod) {
      var need = { P: 1, D: mod[0], C: mod[1], A: mod[2] };
      var xi = [];
      ["P","D","C","A"].forEach(function (role) {
        var pool = scored.filter(function (x) { return x.role === role; })
          .sort(function (a, b) { return rank(b) - rank(a); });
        xi = xi.concat(pool.slice(0, need[role]));
      });
      var total = xi.reduce(function (sum, x) { return sum + rank(x); }, 0);
      if (!best || total > best.total) {
        best = { module: mod.join("-"), xi: xi, total: total };
      }
    });
    var xiNames = {};
    best.xi.forEach(function (x) { xiNames[x.player.name] = true; });
    var alternatives = {};
    ["P","D","C","A"].forEach(function (role) {
      alternatives[role] = scored
        .filter(function (x) { return x.role === role && !xiNames[x.player.name]; })
        .sort(function (a, b) { return rank(b) - rank(a); })
        .slice(0, 2);
    });
    var risks = best.xi.filter(function (x) {
      return x.category !== "titolare" || x.index < 75;
    });
    return { module: best.module, xi: best.xi, alternatives: alternatives,
      risks: risks, scored: scored };
  }


  /* Conguaglio pagabile: mai oltre i crediti effettivamente disponibili
     (attuali dichiarati + bonus gennaio), al netto di quanto il pagatore
     gia' cede/riceve nello scambio inserito. */
  function creditAdjustment(input) {
    var theoretical = Math.max(0, Math.round(Number(input.theoretical || 0)));
    if (input.available === null || input.available === undefined ||
        !Number.isFinite(Number(input.available))) {
      return { known: false, theoretical: theoretical, payable: theoretical,
        shortfall: 0, feasible: null, residualAfter: null };
    }
    var available = Math.max(0, Number(input.available));
    var net = available - Number(input.alreadyGives || 0) +
      Number(input.alreadyReceives || 0);
    var payable = Math.max(0, Math.min(theoretical, Math.floor(net)));
    return {
      known: true, theoretical: theoretical, payable: payable,
      shortfall: theoretical - payable, feasible: payable >= theoretical,
      residualAfter: net - payable
    };
  }

  /* Consigli privati "Chi potresti scambiare": solo rosa propria.
     players: [{name, role, cost, factor, availability}]
     Restituisce max 5 priorita' con una frase semplice. Prudenza:
     infortunio breve, pochi dati o valore residuo buono = non svendere. */
  function tradeCandidates(players, remainingRounds) {
    var remaining = Number(remainingRounds || 23);
    var scored = (players || []).map(function (pl) {
      var cost = Math.max(0, Number(pl.cost || 0));
      var f = pl.factor || null;
      var av = pl.availability || (f && f.availability) || null;
      var est = estimatePlayerValue({ cost: cost, role: pl.role, factor: f,
        availability: av, remainingRounds: remaining });
      if (!est.matched || !f) return null;
      var drop = cost - est.value;
      var dropPct = cost > 0 ? drop / cost : 0;
      var mp = Number(f.mp || 0), minutes = Number(f.minutes || 0);
      var minutesPerMatch = mp > 0 ? Math.round(minutes / mp) : 0;
      var startShare = clamp(Number(f.starts || 0) / PLAYED_ROUNDS, 0, 1);
      var playing = Number(est.playing || 0);
      var prod = Number(est.prod || 0);
      var status = av ? av.status : "ok";
      var missed = av ? Number(av.missed_rounds || 0) : 0;
      var risk = av ? av.risk_level : "dati_insufficienti";
      var calendar = Math.min(est.restCalendarMultiplier || 1,
        est.nextCalendarMultiplier || 1);
      var eligible = cost >= 8 && (
        (drop >= 5 && dropPct >= 0.18) ||
        (cost >= 15 && playing < 0.38) ||
        (cost >= 10 && (status === "out" || status === "dubbio" || risk === "alto"))
      );
      if (!eligible) return null;
      /* Guardrail top player: un calo rispetto a un costo d'acquisto
         altissimo non basta per consigliare lo scambio di un titolare
         solido e performante (caso McTominay: costo 94, 985 minuti,
         11 titolarita' su 12, 4 gol, disponibile, stimato 51).
         Top/solidi escono dai consigli; titolari solidi appena sotto
         soglia possono solo essere "Non svendere". */
      var perfIndex = Number(est.perfIndex || 0);
      var fantamedia = f.fantamedia === null || f.fantamedia === undefined
        ? null : Number(f.fantamedia);
      var topGuard = status === "ok" && risk !== "alto" && (
        (minutes >= 650 && playing >= 0.70 && perfIndex >= 0.60 && est.value >= 25) ||
        (minutes >= 500 && perfIndex >= 0.70 && est.value >= 40));
      if (topGuard || (fantamedia !== null && fantamedia >= 6.8 &&
          status === "ok" && playing >= 0.65 && minutes >= 650)) return null;
      var solidStarter = risk !== "alto" && minutes >= 650 && est.value >= 12 && (
        (perfIndex >= 0.60 && (
          (status === "ok" && playing >= 0.72) ||
          ((status === "out" || status === "dubbio") && missed <= 3 &&
            perfIndex >= 0.65 && est.value >= 20))) ||
        (status === "ok" && perfIndex >= 0.58 && playing >= 0.80 && est.value >= 15));
      var score = clamp(dropPct, 0, 1) * 46 +
        clamp(drop / 60, 0, 1) * 18 +
        clamp(0.55 - playing, 0, 0.55) * 34 +
        clamp(0.45 - prod, 0, 0.45) * 22 +
        (status === "out" ? clamp(missed / remaining, 0, 1) * 18 : 0) +
        (status === "dubbio" ? 4 : 0) +
        (risk === "alto" ? 9 : risk === "moderato" ? 4 : 0) +
        clamp(1 - calendar, 0, 0.09) * 45;
      var temporary = (status === "out" || status === "dubbio") && missed <= 2;
      var fewData = minutes < 450;
      var residualGood = est.value >= cost * 0.75 && playing >= 0.5;
      var label, reason;
      if (solidStarter) {
        label = "Non svendere";
        reason = "Titolarita' e rendimento restano solidi: solo per un'offerta enorme, non svenderlo per il costo pagato.";
      } else if (temporary || fewData || residualGood) {
        label = "Non svendere";
        reason = temporary
          ? "Stop breve o rientro vicino: il calo puo' essere temporaneo, puo' riprendersi."
          : fewData
            ? "Pochi minuti finora: dati insufficienti per liberarsene in fretta."
            : "Valore residuo ancora buono: valuta solo offerte adeguate, senza svendere.";
      } else if ((dropPct >= 0.3 && drop >= 8) ||
          (playing < 0.38 && cost >= 15) || missed >= 5 ||
          (risk === "alto" && dropPct >= 0.18)) {
        label = "Valuta uno scambio";
        reason = missed >= 5
          ? "Assenza lunga: pesa molto sul valore fino a fine stagione."
          : risk === "alto"
            ? "Rischio infortuni alto e valore stimato sotto il costo pagato."
            : playing < 0.38
              ? "Poca titolarita' e minuti incerti rispetto a quanto e' costato."
              : "Finora ha reso sotto le attese: valore stimato nettamente sotto il costo.";
      } else {
        label = "Da monitorare";
        reason = calendar < 0.97
          ? "Calendario sfavorevole e rendimento finora sotto il costo pagato."
          : "Rendimento finora sotto il costo pagato: da tenere d'occhio.";
      }
      return {
        name: pl.name, role: pl.role, cost: cost, value: est.value,
        drop: drop, dropPct: Math.round(dropPct * 100),
        minutesPerMatch: minutesPerMatch,
        startPct: Math.round(startShare * 100),
        status: status, riskLevel: risk, label: label, reason: reason,
        score: Math.round(score * 10) / 10, estimate: est
      };
    }).filter(Boolean);
    return scored.sort(function (a, b) { return b.score - a.score; }).slice(0, 5);
  }

  var api = {
    ROLE_CAP: ROLE_CAP, performanceIndex: performanceIndex,
    starterProbability: starterProbability, lineupCategory: lineupCategory,
    schierabilitaIndex: schierabilitaIndex,
    availabilityMultiplier: availabilityMultiplier,
    riskMultiplier: riskMultiplier, estimatePlayerValue: estimatePlayerValue,
    tradeCandidates: tradeCandidates,
    playerSchierabilita: playerSchierabilita, bestLineup: bestLineup,
    creditAdjustment: creditAdjustment
  };
  global.FantaTradeModel = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
