// FANTA CASTRONUOVO - Edge Function: trade-factors-sync
// Aggiorna IN PLACE i fattori del Valutatore scambi da fonti lecite:
// - statistiche: solo file "light" del dataset Kaggle pubblico, letto in
//   streaming (mai zip intero, CSV intero o oggetti per tutte le righe in RAM;
//   si trattengono solo aggregati Serie A e i giocatori in rosa abbinati)
// - calendario Serie A: openfootball football.json (CC0), ridotto subito
//   alle sole partite future per club
// Disponibilita', rischio, fantamedia, recency/gerarchie Probabili e
// categorie manuali/automatiche NON vengono toccati: l'upsert aggiorna
// solo statistiche/calendario e baseline per delta automatici successivi.
// Solo Super Admin attivo. Storage leggero: ultimo stato, log max 20 righe.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { Unzip, UnzipInflate } from "https://esm.sh/fflate@0.8.2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
function envKey(jsonName: string, legacyName: string): string {
  const raw = Deno.env.get(jsonName) ?? "";
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.default === "string" && parsed.default) return parsed.default;
      const first = Object.values(parsed ?? {}).find((v) => typeof v === "string" && v);
      if (typeof first === "string") return first;
    } catch { return raw; }
  }
  return Deno.env.get(legacyName) ?? "";
}
const ANON_KEY = envKey("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
const SERVICE_KEY = envKey("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const KAGGLE_DATASET = "hubertsidorowicz/football-players-stats-2026-2027";
const KAGGLE_LIST = `https://www.kaggle.com/api/v1/datasets/list/${KAGGLE_DATASET}`;
const KAGGLE_DOWNLOAD = `https://www.kaggle.com/api/v1/datasets/download/${KAGGLE_DATASET}`;
const OPENFOOTBALL = "https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/it.1.json";
const SNAPSHOT = "https://nexsiteyro.github.io/fanta-castronuovo-svincolati/data/trade-factors.json";
const CLUB2OF: Record<string, string> = {
  Atalanta: "Atalanta BC", Bologna: "Bologna FC 1909", Cagliari: "Cagliari Calcio",
  Como: "Como 1907", Fiorentina: "ACF Fiorentina", Frosinone: "Frosinone Calcio",
  Genoa: "Genoa CFC", Inter: "FC Internazionale Milano", Juventus: "Juventus FC",
  Lazio: "SS Lazio", Lecce: "US Lecce", Milan: "AC Milan", Monza: "AC Monza",
  Napoli: "SSC Napoli", Parma: "Parma Calcio 1913", Roma: "AS Roma",
  Sassuolo: "US Sassuolo Calcio", Torino: "Torino FC", Udinese: "Udinese Calcio",
  Venezia: "Venezia FC",
};
const OF2CLUB = Object.fromEntries(Object.entries(CLUB2OF).map(([k, v]) => [v, k]));
const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
function playerKey(name: string): string {
  return String(name || "").replace(/ø/gi, "o").replace(/ð/gi, "d").replace(/ı/g, "i")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

type PlayerAgg = {
  club: string; clubMinutes: number; mp: number; starts: number; minutes: number;
  goals: number; assists: number; yellow: number; red: number;
  clean_sheets: number; saves: number; goals_against: number;
};

/* Parser CSV incrementale: processa una riga alla volta e conserva solo
   aggregati per club Serie A + righe dei giocatori in rosa abbinati. */
class StatsCsvAggregator {
  private header: Map<string, number> | null = null;
  private row: string[] = [];
  private cell = "";
  private inQuotes = false;
  private pendingQuote = false;
  readonly players = new Map<string, PlayerAgg>();
  readonly teams = new Map<string, { gf: number; ga: number }>();
  maxMinutes = 0;
  serieARows = 0;
  constructor(private wanted: Set<string>) {}

  push(text: string) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (this.pendingQuote) {
        this.pendingQuote = false;
        if (ch === '"') { this.cell += '"'; continue; }
        this.inQuotes = false;
        // prosegui processando ch fuori dalle virgolette
      } else if (this.inQuotes) {
        if (ch === '"') this.pendingQuote = true;
        else this.cell += ch;
        continue;
      }
      if (ch === '"' && this.cell === "") this.inQuotes = true;
      else if (ch === ",") { this.row.push(this.cell); this.cell = ""; }
      else if (ch === "\n") { this.row.push(this.cell); this.cell = ""; this.processRow(); this.row = []; }
      else if (ch !== "\r") this.cell += ch;
    }
  }
  end() {
    this.pendingQuote = false;
    this.inQuotes = false;
    if (this.cell || this.row.length) { this.row.push(this.cell); this.cell = ""; this.processRow(); this.row = []; }
    if (!this.header) throw new Error("CSV statistiche vuoto o senza intestazione");
  }
  private processRow() {
    const cells = this.row;
    if (!this.header) {
      this.header = new Map(cells.map((h, i) => [h.trim(), i]));
      for (const required of ["Player", "Comp", "Squad", "MP", "Starts", "Min", "Gls", "Ast", "CrdY", "CrdR", "CS", "Saves", "GA"]) {
        if (!this.header.has(required)) throw new Error("Colonna statistiche mancante: " + required);
      }
      return;
    }
    if (cells.length < 2) return;
    const get = (name: string) => cells[this.header!.get(name)!] ?? "";
    if (get("Comp") !== "it Serie A") return;
    this.serieARows++;
    const squad = get("Squad");
    const team = this.teams.get(squad) ?? { gf: 0, ga: 0 };
    team.gf += num(get("Gls"));
    team.ga += num(get("GA"));
    this.teams.set(squad, team);
    const minutes = num(get("Min"));
    if (minutes > this.maxMinutes) this.maxMinutes = minutes;
    const player = get("Player");
    if (!this.wanted.has(player)) return;
    const agg = this.players.get(player) ?? {
      club: squad, clubMinutes: -1, mp: 0, starts: 0, minutes: 0, goals: 0,
      assists: 0, yellow: 0, red: 0, clean_sheets: 0, saves: 0, goals_against: 0,
    };
    if (minutes > agg.clubMinutes) { agg.club = squad; agg.clubMinutes = minutes; }
    agg.mp += num(get("MP")); agg.starts += num(get("Starts")); agg.minutes += minutes;
    agg.goals += num(get("Gls")); agg.assists += num(get("Ast"));
    agg.yellow += num(get("CrdY")); agg.red += num(get("CrdR"));
    agg.clean_sheets += num(get("CS")); agg.saves += num(get("Saves"));
    agg.goals_against += num(get("GA"));
    this.players.set(player, agg);
  }
}

function collectCsvNames(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (/\.csv$/i.test(value)) out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectCsvNames(item, out);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectCsvNames(item, out);
  }
  return out;
}

async function kaggleStatsFile(): Promise<string> {
  try {
    const res = await fetch(KAGGLE_LIST, { headers: { Accept: "application/json" } });
    if (res.ok) {
      const names = [...new Set(collectCsvNames(await res.json()))];
      const light = names.find((n) => /players_data_light-.*\.csv$/i.test(n));
      if (light) return light;
      const full = names.find((n) => /players_data-.*\.csv$/i.test(n) && !/light/i.test(n));
      if (full) return full;
    } else {
      await res.body?.cancel();
    }
  } catch { /* fallback sul nome noto del file light */ }
  return "players_data_light-2026_2027.csv";
}

/* Scarica UN solo file Kaggle e lo elabora in streaming. Kaggle puo'
   rispondere con CSV grezzo oppure con uno zip contenente quel file:
   in entrambi i casi non viene mai materializzato l'intero contenuto. */
async function streamKaggleStats(wanted: Set<string>) {
  const fileName = await kaggleStatsFile();
  const url = `${KAGGLE_DOWNLOAD}/${fileName.split("/").map(encodeURIComponent).join("/")}`;
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error("Download statistiche non riuscito: " + res.status);
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > 40 * 1024 * 1024) {
    await res.body.cancel();
    throw new Error("File statistiche troppo grande per l'aggiornamento leggero");
  }
  const agg = new StatsCsvAggregator(wanted);
  const decoder = new TextDecoder();
  const feed = (bytes: Uint8Array, final = false) => {
    agg.push(decoder.decode(bytes, { stream: !final }));
    if (final) agg.end();
  };
  const reader = res.body.getReader();
  let downloaded = 0;
  const first = await reader.read();
  if (first.done || !first.value) throw new Error("Download statistiche vuoto");
  downloaded += first.value.byteLength;
  const isZip = first.value.length >= 4 && first.value[0] === 0x50 && first.value[1] === 0x4b;
  if (!isZip) {
    feed(first.value);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      if (downloaded > 40 * 1024 * 1024) { await reader.cancel(); throw new Error("File statistiche troppo grande"); }
      feed(value);
    }
    feed(new Uint8Array(), true);
  } else {
    let sawCsv = false;
    let unzipError: Error | null = null;
    const unzip = new Unzip();
    unzip.register(UnzipInflate);
    unzip.onfile = (file) => {
      if (sawCsv || !/\.csv$/i.test(file.name)) return;
      sawCsv = true;
      file.ondata = (err, data, final) => {
        if (err) { unzipError = err instanceof Error ? err : new Error(String(err)); return; }
        if (data?.length) feed(data);
        if (final) feed(new Uint8Array(), true);
      };
      file.start();
    };
    unzip.push(first.value, false);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { unzip.push(new Uint8Array(), true); break; }
      downloaded += value.byteLength;
      if (downloaded > 40 * 1024 * 1024) { await reader.cancel(); throw new Error("File statistiche troppo grande"); }
      unzip.push(value, false);
      if (unzipError) throw unzipError;
    }
    if (unzipError) throw unzipError;
    if (!sawCsv) throw new Error("CSV statistiche non trovato nel file scaricato");
  }
  if (agg.serieARows < 100 || agg.teams.size < 10) {
    throw new Error("Statistiche Serie A insufficienti: aggiornamento annullato, dati precedenti conservati");
  }
  return { agg, fileName, downloaded };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Metodo non consentito" }, 405);
  const auth = req.headers.get("Authorization") ?? "";
  const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } } });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData.user) return json({ error: "Sessione non valida" }, 401);
  const admin = createClient(SUPABASE_URL, SERVICE_KEY);
  const { data: profile } = await admin.from("profiles").select("role,active").eq("id", userData.user.id).single();
  if (!profile || profile.role !== "super_admin" || !profile.active) {
    return json({ error: "Solo il Super Admin puo aggiornare i fattori" }, 403);
  }
  try {
    const factorColumns = "player_key,roster_name,matched_name,club,mp,starts,minutes,goals,assists,yellow,red,clean_sheets,saves,goals_against,team_gf_pg,team_ga_pg,rest_ease,next_ease,next_fixtures,stats_present,updated_at,baseline_mp,baseline_starts,baseline_minutes,baseline_at";
    const { count } = await admin.from("roster_player_factors")
      .select("player_key", { count: "exact", head: true });
    if (!count) {
      // Bootstrap una tantum dallo snapshot pubblicato nel repo.
      const snap = await (await fetch(SNAPSHOT)).json();
      const factors = snap.players.map((p: any) => ({
        player_key: p.player_key, roster_name: p.roster_name, matched_name: p.matched_name,
        club: p.club, mp: p.mp, starts: p.starts, minutes: p.minutes, goals: p.goals,
        assists: p.assists, yellow: p.yellow, red: p.red, clean_sheets: p.clean_sheets,
        saves: p.saves, goals_against: p.goals_against, team_gf_pg: p.team_gf_pg,
        team_ga_pg: p.team_ga_pg, rest_ease: p.rest_ease, next_ease: p.next_ease,
        next_fixtures: p.next_fixtures.join("; "), stats_present: p.stats_present,
        source_name: "Snapshot repo", source_url: SNAPSHOT,
      }));
      const avail = snap.players.map((p: any) => ({
        player_key: p.player_key, roster_name: p.roster_name, ...p.availability,
        source_name: "Snapshot repo", source_url: SNAPSHOT,
      }));
      const { error: fErr } = await admin.from("roster_player_factors").upsert(factors);
      if (fErr) throw fErr;
      const { error: aErr } = await admin.from("player_availability").upsert(avail);
      if (aErr) throw aErr;
    }
    const [{ data: factors, error: factorsErr }, { data: roster, error: rosterErr }] = await Promise.all([
      admin.from("roster_player_factors").select(factorColumns),
      admin.from("roster_players").select("name,role"),
    ]);
    if (factorsErr) throw factorsErr;
    if (rosterErr) throw rosterErr;
    if (!factors?.length) throw new Error("Nessun fattore in rosa da aggiornare");
    const roleByKey = new Map((roster ?? []).map((r: any) => [playerKey(r.name), r.role]));
    const wanted = new Set(factors.map((f: any) => String(f.matched_name)));

    const { agg, fileName } = await streamKaggleStats(wanted);
    const matchedStats = factors.filter((f: any) => agg.players.has(f.matched_name)).length;
    if (matchedStats < Math.min(150, factors.length)) {
      throw new Error(`Abbinamenti statistiche insufficienti (${matchedStats}/${factors.length}): aggiornamento annullato, dati precedenti conservati`);
    }
    const playedRounds = Math.max(1, Math.round(agg.maxMinutes / 90));

    // Calendario openfootball (CC0): conserva solo le future partite per club.
    const calRes = await fetch(OPENFOOTBALL);
    if (!calRes.ok) throw new Error("Download calendario non riuscito: " + calRes.status);
    const cal = await calRes.json();
    const today = new Date().toISOString().slice(0, 10);
    const fixturesByClub = new Map<string, { opp: string; home: boolean; date: string }[]>();
    for (const m of cal.matches ?? []) {
      if (!m.date || m.date < today || m.score?.ft) continue;
      const home = OF2CLUB[m.team1], away = OF2CLUB[m.team2];
      if (!home || !away) continue;
      const homeList = fixturesByClub.get(home) ?? [];
      homeList.push({ opp: away, home: true, date: m.date });
      fixturesByClub.set(home, homeList);
      const awayList = fixturesByClub.get(away) ?? [];
      awayList.push({ opp: home, home: false, date: m.date });
      fixturesByClub.set(away, awayList);
    }
    const teamCount = Math.max(1, agg.teams.size);
    const avgGf = [...agg.teams.values()].reduce((s, t) => s + t.gf, 0) / teamCount / playedRounds;
    const avgGa = [...agg.teams.values()].reduce((s, t) => s + t.ga, 0) / teamCount / playedRounds;
    const ease = (role: string, fx: { opp: string; home: boolean }[]) => {
      if (!fx.length) return 0;
      const vals = fx.map((f) => {
        const t = agg.teams.get(f.opp);
        const oppGaPg = t ? t.ga / playedRounds : avgGa;
        const oppGfPg = t ? t.gf / playedRounds : avgGf;
        const v = (role === "A" || role === "C")
          ? (avgGa - oppGaPg) / 0.8
          : (avgGf - oppGfPg) / 0.8;
        return clamp(v + (f.home ? 0.12 : -0.12), -1, 1);
      });
      return Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 1000) / 1000;
    };

    const now = new Date().toISOString();
    let preservedMissing = 0;
    const updates = factors.map((f: any) => {
      const stats = agg.players.get(f.matched_name);
      if (!stats && f.stats_present) preservedMissing++;
      const club = stats?.club ?? f.club;
      const fx = fixturesByClub.get(club) ?? [];
      const role = roleByKey.get(f.player_key) ?? "C";
      const t = agg.teams.get(club);
      return {
        player_key: f.player_key, roster_name: f.roster_name, matched_name: f.matched_name,
        club,
        mp: stats?.mp ?? (f.stats_present ? f.mp : 0),
        starts: stats?.starts ?? (f.stats_present ? f.starts : 0),
        minutes: stats?.minutes ?? (f.stats_present ? f.minutes : 0),
        goals: stats?.goals ?? (f.stats_present ? f.goals : 0),
        assists: stats?.assists ?? (f.stats_present ? f.assists : 0),
        yellow: stats?.yellow ?? (f.stats_present ? f.yellow : 0),
        red: stats?.red ?? (f.stats_present ? f.red : 0),
        clean_sheets: stats?.clean_sheets ?? (f.stats_present ? f.clean_sheets : 0),
        saves: stats?.saves ?? (f.stats_present ? f.saves : 0),
        goals_against: stats?.goals_against ?? (f.stats_present ? f.goals_against : 0),
        team_gf_pg: t ? Math.round(t.gf / playedRounds * 100) / 100 : f.team_gf_pg,
        team_ga_pg: t ? Math.round(t.ga / playedRounds * 100) / 100 : f.team_ga_pg,
        rest_ease: ease(role, fx), next_ease: ease(role, fx.slice(0, 5)),
        next_fixtures: fx.slice(0, 5)
          .map((x) => `${x.opp} (${x.home ? "C" : "T"}) ${x.date.slice(8, 10)}/${x.date.slice(5, 7)}`).join("; "),
        stats_present: stats ? true : Boolean(f.stats_present),
        source_name: "Kaggle file light (streaming) + openfootball CC0",
        source_url: "https://www.kaggle.com/datasets/hubertsidorowicz/football-players-stats-2026-2027",
        // Baseline = totali prima di questa sync: il job Probabili può
        // ricavare delta presenze/titolarità/minuti senza inventare panchine.
        baseline_mp: f.mp, baseline_starts: f.starts,
        baseline_minutes: f.minutes, baseline_at: f.updated_at ?? now,
        updated_at: now,
      };
    });
    // Upsert a blocchi: payload piccoli, nessun picco di memoria/JSON gigante.
    for (let i = 0; i < updates.length; i += 50) {
      const { error: upErr } = await admin.from("roster_player_factors")
        .upsert(updates.slice(i, i + 50));
      if (upErr) throw upErr;
    }
    await admin.from("data_sync_log").insert({
      kind: "trade_factors_sync",
      detail: `${updates.length} giocatori aggiornati; statistiche abbinate ${matchedStats}; file ${fileName} in streaming + calendario`,
    });
    const { data: logs } = await admin.from("data_sync_log")
      .select("id").order("id", { ascending: false }).range(20, 500);
    if (logs?.length) await admin.from("data_sync_log").delete().in("id", logs.map((l: any) => l.id));
    return json({
      ok: true, updated: updates.length, matched_stats: matchedStats,
      preserved_missing: preservedMissing, played_rounds: playedRounds,
      stats_file: fileName, updated_at: now,
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Aggiornamento non riuscito" }, 500);
  }
});
