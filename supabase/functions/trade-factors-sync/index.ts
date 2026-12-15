// FANTA CASTRONUOVO - Edge Function: trade-factors-sync
// Aggiorna IN PLACE i fattori del Valutatore scambi v2 da fonti lecite:
// - statistiche stagionali: dataset Kaggle pubblico (snapshot fattuale,
//   aggiornato dall'autore; nessun scraping di Fantacalcio.it/SOS Fanta)
// - calendario Serie A: openfootball football.json (CC0)
// La disponibilita'/rischio infortuni NON viene toccata: resta snapshot +
// editor Super Admin, perche' non esiste un feed gratuito licenziato.
// Solo Super Admin attivo. Storage leggero: nessuna copia delle fonti,
// data_sync_log conserva solo le ultime 20 righe.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { strFromU8, unzipSync } from "https://esm.sh/fflate@0.8.2";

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

const KAGGLE_ZIP = "https://www.kaggle.com/api/v1/datasets/download/hubertsidorowicz/football-players-stats-2026-2027";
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

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows[0];
  return rows.slice(1).filter((r) => r.length > 1)
    .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const num = (v: string | undefined) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
function playerKey(name: string): string {
  return String(name || "").replace(/ø/gi, "o").replace(/ð/gi, "d").replace(/ı/g, "i")
    .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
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
    // Bootstrap se le tabelle sono vuote: snapshot pubblicato nel repo.
    const { count } = await admin.from("roster_player_factors").select("player_key", { count: "exact", head: true });
    if (!count) {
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
      await admin.from("roster_player_factors").upsert(factors);
      await admin.from("player_availability").upsert(avail);
    }
    const [{ data: factors }, { data: roster }] = await Promise.all([
      admin.from("roster_player_factors").select("*"),
      admin.from("roster_players").select("name,role"),
    ]);
    const roleByKey = new Map((roster ?? []).map((r: any) => [playerKey(r.name), r.role]));

    // Statistiche Kaggle (zip pubblico, nessuna chiave).
    const zipRes = await fetch(KAGGLE_ZIP);
    if (!zipRes.ok) throw new Error("Download statistiche non riuscito: " + zipRes.status);
    const files = unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
    const csvName = Object.keys(files).find((n) => n.includes("players_data-") && !n.includes("light"));
    if (!csvName) throw new Error("CSV statistiche non trovato nello zip");
    const all = parseCsv(strFromU8(files[csvName])).filter((r) => r.Comp === "it Serie A");
    const byPlayer = new Map<string, Record<string, string>[]>();
    for (const r of all) {
      const list = byPlayer.get(r.Player) ?? []; list.push(r); byPlayer.set(r.Player, list);
    }
    const teams = new Map<string, { gf: number; ga: number }>();
    for (const r of all) {
      const t = teams.get(r.Squad) ?? { gf: 0, ga: 0 };
      t.gf += num(r.Gls); t.ga += num(r.GA); teams.set(r.Squad, t);
    }
    const playedRounds = Math.max(1, Math.round(Math.max(...all.map((r) => num(r.Min))) / 90));

    // Calendario openfootball (CC0): solo partite future da oggi.
    const cal = await (await fetch(OPENFOOTBALL)).json();
    const today = new Date().toISOString().slice(0, 10);
    const future = (cal.matches ?? []).filter((m: any) => m.date >= today && !m.score?.ft);
    const avgGf = [...teams.values()].reduce((s, t) => s + t.gf, 0) / teams.size / playedRounds;
    const avgGa = [...teams.values()].reduce((s, t) => s + t.ga, 0) / teams.size / playedRounds;
    const ease = (role: string, fx: { opp: string; home: boolean }[]) => {
      if (!fx.length) return 0;
      const vals = fx.map((f) => {
        const t = teams.get(f.opp) ?? { gf: avgGf * playedRounds, ga: avgGa * playedRounds };
        const v = (role === "A" || role === "C")
          ? (avgGa - t.ga / playedRounds) / 0.8
          : (avgGf - t.gf / playedRounds) / 0.8;
        return clamp(v + (f.home ? 0.12 : -0.12), -1, 1);
      });
      return Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 1000) / 1000;
    };

    const now = new Date().toISOString();
    const updates = (factors ?? []).map((f: any) => {
      const rows = byPlayer.get(f.matched_name) ?? [];
      const sum = (k: string) => rows.reduce((s, r) => s + num(r[k]), 0);
      const club = rows.length
        ? rows.slice().sort((a, b) => num(b.Min) - num(a.Min))[0].Squad : f.club;
      const of = CLUB2OF[club];
      const fx = future.flatMap((m: any) =>
        m.team1 === of ? [{ opp: OF2CLUB[m.team2], home: true, date: m.date }]
        : m.team2 === of ? [{ opp: OF2CLUB[m.team1], home: false, date: m.date }] : []);
      const role = roleByKey.get(f.player_key) ?? "C";
      const t = teams.get(club);
      return {
        ...f, club,
        mp: sum("MP"), starts: sum("Starts"), minutes: sum("Min"),
        goals: sum("Gls"), assists: sum("Ast"), yellow: sum("CrdY"), red: sum("CrdR"),
        clean_sheets: sum("CS"), saves: sum("Saves"), goals_against: sum("GA"),
        team_gf_pg: t ? Math.round(t.gf / playedRounds * 100) / 100 : f.team_gf_pg,
        team_ga_pg: t ? Math.round(t.ga / playedRounds * 100) / 100 : f.team_ga_pg,
        rest_ease: ease(role, fx), next_ease: ease(role, fx.slice(0, 5)),
        next_fixtures: fx.slice(0, 5)
          .map((x) => `${x.opp} (${x.home ? "C" : "T"}) ${x.date.slice(8, 10)}/${x.date.slice(5, 7)}`).join("; "),
        stats_present: rows.length > 0,
        source_name: "Kaggle snapshot + openfootball CC0",
        source_url: "https://www.kaggle.com/datasets/hubertsidorowicz/football-players-stats-2026-2027",
        updated_at: now,
      };
    });
    const { error: upErr } = await admin.from("roster_player_factors").upsert(updates);
    if (upErr) throw upErr;
    await admin.from("data_sync_log").insert({
      kind: "trade_factors_sync",
      detail: `${updates.length} giocatori aggiornati (statistiche + calendario)`,
    });
    const { data: logs } = await admin.from("data_sync_log")
      .select("id").order("id", { ascending: false }).range(20, 500);
    if (logs?.length) await admin.from("data_sync_log").delete().in("id", logs.map((l: any) => l.id));
    return json({ ok: true, updated: updates.length, played_rounds: playedRounds, updated_at: now });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Aggiornamento non riuscito" }, 500);
  }
});
