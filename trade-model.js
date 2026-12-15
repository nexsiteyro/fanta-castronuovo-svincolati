"use strict";
/* FANTA CASTRONUOVO - Modello Valutatore scambi v2 (rest of season).
   Funzioni pure, senza DOM: usate da script.js e dai test Node.
   Stima orientata al valore fino a fine stagione:
   - valore stagionale = 45% costo acquisto + 55% valore rendimento stagionale
     (minuti/titolarita' attesi + produzione, con shrinkage per pochi minuti)
   - disponibilita': penalita' proporzionata alle giornate residue perse
   - rischio infortuni: alto -6%, moderato -3% (solo con evidenze)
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

  var api = {
    ROLE_CAP: ROLE_CAP, performanceIndex: performanceIndex,
    starterProbability: starterProbability, lineupCategory: lineupCategory,
    schierabilitaIndex: schierabilitaIndex,
    availabilityMultiplier: availabilityMultiplier,
    riskMultiplier: riskMultiplier, estimatePlayerValue: estimatePlayerValue
  };
  global.FantaTradeModel = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
