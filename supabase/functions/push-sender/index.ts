// FANTA CASTRONUOVO - Edge Function: push-sender (v41)
//
// Invia le notifiche Web Push accodate in public.notification_outbox
// (vedi supabase/v41-pwa-notifiche-push.sql e v41-ISTRUZIONI.md).
//
// Azioni (POST JSON):
//   { "action": "dispatch", "limit": 50 }
//     Solo con header x-push-secret = secret PUSH_SENDER_SECRET.
//     La chiama pg_cron/pg_net ogni minuto (push_invoke_sender).
//     Per questo la funzione va deployata con verify_jwt DISATTIVATO:
//     l'autenticazione è il secret condiviso, verificato qui dentro.
//   { "action": "test" }
//     Solo con Authorization: Bearer <JWT utente>. Invia una notifica
//     di prova SOLO a se stesso (max 1/minuto, registrata in outbox).
//
// Secret richiesti (mai nel repo/frontend):
//   VAPID_PUBLIC_KEY   base64url, 65 byte (da npx web-push generate-vapid-keys)
//   VAPID_PRIVATE_KEY  base64url, 32 byte
//   VAPID_SUBJECT      es. mailto:... oppure https://...
//   PUSH_SENDER_SECRET stringa casuale lunga, uguale a Vault
//                      "push_sender_secret" lato database
// Opzionali:
//   PUSH_ICON_URL, PUSH_BADGE_URL (default: assets del portale,
//   percorsi relativi risolti dal service worker sullo scope)
// SUPABASE_URL / chiavi service e anon sono fornite da Supabase.
//
// Implementazione Web Push senza dipendenze Node: VAPID (RFC 8292,
// JWT ES256) e cifratura aes128gcm (RFC 8291) con WebCrypto, così le
// chiavi restano nel formato raw base64url di `npx web-push`.

import { createClient } from "jsr:@supabase/supabase-js@2";

// deno-lint-ignore no-explicit-any
type DbClient = any;

interface OutboxRow {
  id: string;
  profile_id: string;
  category: string;
  title: string;
  body: string;
  url: string;
  tag: string | null;
  ttl_seconds: number;
  urgency: string;
  dedupe_key: string;
  status: string;
  attempts: number;
}

interface SubscriptionRow {
  id: string;
  profile_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";

function envKey(jsonName: string, legacyName: string): string {
  const raw = Deno.env.get(jsonName) ?? "";
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.default === "string" && parsed.default) {
        return parsed.default;
      }
      const first = Object.values(parsed ?? {}).find(
        (value) => typeof value === "string" && value,
      );
      if (typeof first === "string") return first;
    } catch {
      return raw;
    }
  }
  return Deno.env.get(legacyName) ?? "";
}

const SUPABASE_ANON_KEY = envKey(
  "SUPABASE_PUBLISHABLE_KEYS",
  "SUPABASE_ANON_KEY",
);
const SERVICE_ROLE_KEY = envKey(
  "SUPABASE_SECRET_KEYS",
  "SUPABASE_SERVICE_ROLE_KEY",
);
const VAPID_PUBLIC_KEY = (Deno.env.get("VAPID_PUBLIC_KEY") ?? "").trim();
const VAPID_PRIVATE_KEY = (Deno.env.get("VAPID_PRIVATE_KEY") ?? "").trim();
const VAPID_SUBJECT = (Deno.env.get("VAPID_SUBJECT") ?? "").trim();
const PUSH_SENDER_SECRET = Deno.env.get("PUSH_SENDER_SECRET") ?? "";
const PUSH_ICON_URL = Deno.env.get("PUSH_ICON_URL") ??
  "assets/portale-interattivo-icon.jpg";
const PUSH_BADGE_URL = Deno.env.get("PUSH_BADGE_URL") ??
  "assets/portale-interattivo-icon.jpg";

const MAX_ATTEMPTS = 5;
const BACKOFF_SECONDS = [60, 300, 900, 3600];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-push-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// === PUSH CRYPTO START (funzioni pure WebCrypto, testabili fuori Deno) ===

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmacSha256(
  key: Uint8Array,
  data: Uint8Array,
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    data as BufferSource,
  );
  return new Uint8Array(signature);
}

// HKDF-Extract(salt, ikm) con SHA-256.
async function hkdfExtract(
  salt: Uint8Array,
  ikm: Uint8Array,
): Promise<Uint8Array> {
  return hmacSha256(salt, ikm);
}

// HKDF-Expand(prk, info, length) con SHA-256 (length <= 255*32).
async function hkdfExpand(
  prk: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const blocks: Uint8Array[] = [];
  let previous = new Uint8Array(0);
  let produced = 0;
  for (let counter = 1; produced < length; counter++) {
    previous = await hmacSha256(
      prk,
      concatBytes(previous, info, new Uint8Array([counter])),
    );
    blocks.push(previous);
    produced += previous.length;
  }
  return concatBytes(...blocks).slice(0, length);
}

// Cifratura payload RFC 8291 (Content-Encoding: aes128gcm).
// p256dh: chiave pubblica del browser (65 byte), auth: segreto (16 byte).
async function encryptPushPayload(
  payload: Uint8Array,
  p256dhBase64Url: string,
  authBase64Url: string,
): Promise<Uint8Array> {
  const uaPublic = base64UrlToBytes(p256dhBase64Url);
  const authSecret = base64UrlToBytes(authBase64Url);
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error("p256dh non valido");
  }
  if (authSecret.length < 16) throw new Error("auth secret non valido");

  const uaKey = await crypto.subtle.importKey(
    "raw",
    uaPublic as BufferSource,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const asPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", ephemeral.publicKey),
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaKey },
      ephemeral.privateKey,
      256,
    ),
  );

  const encoder = new TextEncoder();
  const prkKey = await hkdfExtract(authSecret, ecdhSecret);
  const keyInfo = concatBytes(
    encoder.encode("WebPush: info"),
    new Uint8Array([0]),
    uaPublic,
    asPublic,
  );
  const ikm = await hkdfExpand(prkKey, keyInfo, 32);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(
    prk,
    concatBytes(
      encoder.encode("Content-Encoding: aes128gcm"),
      new Uint8Array([0]),
    ),
    16,
  );
  const nonce = await hkdfExpand(
    prk,
    concatBytes(
      encoder.encode("Content-Encoding: nonce"),
      new Uint8Array([0]),
    ),
    12,
  );

  // Delimitatore di padding finale 0x02 (ultimo record, RFC 8188/8291).
  const plaintext = concatBytes(payload, new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey(
    "raw",
    cek as BufferSource,
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce as BufferSource },
      aesKey,
      plaintext as BufferSource,
    ),
  );

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096, false);
  return concatBytes(
    salt,
    recordSize,
    new Uint8Array([asPublic.length]),
    asPublic,
    ciphertext,
  );
}

// Importa la chiave privata VAPID raw (32 byte) + pubblica (65 byte)
// come JWK EC P-256 per la firma ES256.
async function importVapidPrivateKey(
  publicKeyBase64Url: string,
  privateKeyBase64Url: string,
): Promise<CryptoKey> {
  const publicBytes = base64UrlToBytes(publicKeyBase64Url);
  const privateBytes = base64UrlToBytes(privateKeyBase64Url);
  if (publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    throw new Error("VAPID_PUBLIC_KEY non valida (attesi 65 byte)");
  }
  if (privateBytes.length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY non valida (attesi 32 byte)");
  }
  return crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: bytesToBase64Url(publicBytes.slice(1, 33)),
      y: bytesToBase64Url(publicBytes.slice(33, 65)),
      d: bytesToBase64Url(privateBytes),
      ext: true,
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
}

// JWT VAPID (RFC 8292): aud = origin dell'endpoint, exp <= 24h.
async function createVapidJwt(
  endpoint: string,
  subject: string,
  privateKey: CryptoKey,
): Promise<string> {
  const encoder = new TextEncoder();
  const header = bytesToBase64Url(
    encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })),
  );
  const claims = bytesToBase64Url(
    encoder.encode(JSON.stringify({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
      sub: subject,
    })),
  );
  const signingInput = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      encoder.encode(signingInput) as BufferSource,
    ),
  );
  return `${signingInput}.${bytesToBase64Url(signature)}`;
}

// === PUSH CRYPTO END ===

interface VapidConfig {
  publicKey: string;
  subject: string;
  privateKey: CryptoKey;
}

let vapidConfigPromise: Promise<VapidConfig> | null = null;

function getVapidConfig(): Promise<VapidConfig> {
  if (!vapidConfigPromise) {
    vapidConfigPromise = (async () => {
      if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
        throw new Error(
          "Secret VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY mancanti",
        );
      }
      if (
        !VAPID_SUBJECT.startsWith("mailto:") &&
        !VAPID_SUBJECT.startsWith("https://")
      ) {
        throw new Error(
          "VAPID_SUBJECT deve iniziare con mailto: oppure https://",
        );
      }
      return {
        publicKey: VAPID_PUBLIC_KEY,
        subject: VAPID_SUBJECT,
        privateKey: await importVapidPrivateKey(
          VAPID_PUBLIC_KEY,
          VAPID_PRIVATE_KEY,
        ),
      };
    })();
  }
  return vapidConfigPromise;
}

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a) as BufferSource),
    crypto.subtle.digest("SHA-256", encoder.encode(b) as BufferSource),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
  return diff === 0;
}

type SendOutcome = "sent" | "gone" | "retry" | "permanent";

async function sendToSubscription(
  subscription: SubscriptionRow,
  payloadText: string,
  row: OutboxRow,
  vapid: VapidConfig,
): Promise<{ outcome: SendOutcome; detail: string }> {
  try {
    const body = await encryptPushPayload(
      new TextEncoder().encode(payloadText),
      subscription.p256dh,
      subscription.auth,
    );
    const jwt = await createVapidJwt(
      subscription.endpoint,
      vapid.subject,
      vapid.privateKey,
    );
    const headers: Record<string, string> = {
      "Authorization": `vapid t=${jwt}, k=${vapid.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": String(Math.min(Math.max(row.ttl_seconds || 86400, 60), 604800)),
      "Urgency": ["low", "normal", "high"].includes(row.urgency)
        ? row.urgency
        : "normal",
    };
    if (row.tag) {
      // Topic: max 32 caratteri URL-safe; hash stabile del tag così il
      // push service può collassare notifiche superate (es. outbid).
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(row.tag) as BufferSource,
      );
      headers["Topic"] = bytesToBase64Url(new Uint8Array(digest)).slice(0, 22);
    }
    const response = await fetch(subscription.endpoint, {
      method: "POST",
      headers,
      body: body as unknown as BodyInit,
    });
    // Consuma il corpo per liberare la connessione; non loggarlo
    // (può contenere dettagli dell'endpoint).
    await response.text().catch(() => "");
    if (response.status >= 200 && response.status < 300) {
      return { outcome: "sent", detail: `HTTP ${response.status}` };
    }
    if (response.status === 404 || response.status === 410) {
      return { outcome: "gone", detail: `HTTP ${response.status}` };
    }
    if (
      response.status === 408 || response.status === 429 ||
      response.status >= 500
    ) {
      return { outcome: "retry", detail: `HTTP ${response.status}` };
    }
    // 400/401/403/413...: configurazione VAPID o payload da correggere,
    // ritentare identico non serve.
    return { outcome: "permanent", detail: `HTTP ${response.status}` };
  } catch (error) {
    return {
      outcome: "retry",
      detail: error instanceof Error ? error.message : "errore di rete",
    };
  }
}

function buildPayload(row: OutboxRow): string {
  return JSON.stringify({
    title: row.title,
    body: row.body,
    url: row.url || "dashboard.html",
    icon: PUSH_ICON_URL,
    badge: PUSH_BADGE_URL,
    tag: row.tag || row.category,
    category: row.category,
    notificationId: row.id,
    timestamp: Date.now(),
  });
}

interface ProcessSummary {
  claimed: number;
  sent: number;
  skipped: number;
  failed: number;
  retry: number;
  subscriptionsRemoved: number;
}

async function processRows(
  db: DbClient,
  rows: OutboxRow[],
): Promise<ProcessSummary> {
  const summary: ProcessSummary = {
    claimed: rows.length,
    sent: 0,
    skipped: 0,
    failed: 0,
    retry: 0,
    subscriptionsRemoved: 0,
  };
  if (rows.length === 0) return summary;

  const vapid = await getVapidConfig();
  const profileIds = [...new Set(rows.map((row) => row.profile_id))];
  const { data: subscriptions, error: subError } = await db
    .from("push_subscriptions")
    .select("id, profile_id, endpoint, p256dh, auth")
    .in("profile_id", profileIds)
    .eq("enabled", true);
  if (subError) throw new Error(`Lettura subscription: ${subError.message}`);

  const byProfile = new Map<string, SubscriptionRow[]>();
  for (const sub of (subscriptions ?? []) as SubscriptionRow[]) {
    const list = byProfile.get(sub.profile_id) ?? [];
    list.push(sub);
    byProfile.set(sub.profile_id, list);
  }

  for (const row of rows) {
    const targets = byProfile.get(row.profile_id) ?? [];
    if (targets.length === 0) {
      await db.from("notification_outbox").update({
        status: "skipped",
        error: "no_active_subscription",
        claimed_at: null,
      }).eq("id", row.id);
      summary.skipped++;
      continue;
    }

    const payload = buildPayload(row);
    const results = await Promise.all(
      targets.map(async (sub) => ({
        sub,
        ...(await sendToSubscription(sub, payload, row, vapid)),
      })),
    );

    const goneIds = results.filter((r) => r.outcome === "gone")
      .map((r) => r.sub.id);
    if (goneIds.length > 0) {
      const { error } = await db.from("push_subscriptions")
        .delete().in("id", goneIds);
      if (!error) summary.subscriptionsRemoved += goneIds.length;
    }
    const sentIds = results.filter((r) => r.outcome === "sent")
      .map((r) => r.sub.id);
    if (sentIds.length > 0) {
      await db.from("push_subscriptions")
        .update({ last_seen_at: new Date().toISOString() })
        .in("id", sentIds);
    }

    const details = results.map((r) => r.detail).join("; ").slice(0, 500);
    if (sentIds.length > 0) {
      await db.from("notification_outbox").update({
        status: "sent",
        sent_at: new Date().toISOString(),
        error: results.some((r) => r.outcome !== "sent") ? details : null,
        claimed_at: null,
      }).eq("id", row.id);
      summary.sent++;
    } else if (results.every((r) => r.outcome === "gone")) {
      await db.from("notification_outbox").update({
        status: "skipped",
        error: `subscriptions_gone: ${details}`.slice(0, 500),
        claimed_at: null,
      }).eq("id", row.id);
      summary.skipped++;
    } else if (
      results.some((r) => r.outcome === "retry") &&
      row.attempts < MAX_ATTEMPTS
    ) {
      const backoff = BACKOFF_SECONDS[
        Math.min(Math.max(row.attempts - 1, 0), BACKOFF_SECONDS.length - 1)
      ];
      await db.from("notification_outbox").update({
        status: "pending",
        next_attempt_at: new Date(Date.now() + backoff * 1000).toISOString(),
        error: details,
        claimed_at: null,
      }).eq("id", row.id);
      summary.retry++;
    } else {
      await db.from("notification_outbox").update({
        status: "failed",
        error: details,
        claimed_at: null,
      }).eq("id", row.id);
      summary.failed++;
    }
  }
  return summary;
}

function serviceClient(): DbClient {
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_URL / chiave service mancanti");
  }
  return createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function handleDispatch(limitRaw: unknown): Promise<Response> {
  const limit = Math.min(
    Math.max(Math.trunc(Number(limitRaw) || 50), 1),
    100,
  );
  const db = serviceClient();
  const { data, error } = await db.rpc("claim_notification_outbox", {
    p_limit: limit,
  });
  if (error) {
    return json({ error: `Claim outbox fallito: ${error.message}` }, 500);
  }
  try {
    const summary = await processRows(db, (data ?? []) as OutboxRow[]);
    return json({ ok: true, ...summary });
  } catch (error) {
    // Configurazione VAPID errata ecc.: le righe restano 'sending' e
    // verranno riprese dal claim dopo 5 minuti (attempts già contati).
    console.error("push-sender dispatch:", error);
    return json(
      { error: error instanceof Error ? error.message : "Errore sender" },
      500,
    );
  }
}

async function handleTest(req: Request): Promise<Response> {
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token || !SUPABASE_URL || !SUPABASE_ANON_KEY) {
    return json({ error: "Non autenticato" }, 401);
  }
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await anon.auth.getUser(token);
  if (userError || !userData?.user) {
    return json({ error: "Sessione non valida" }, 401);
  }
  const profileId = userData.user.id;

  const db = serviceClient();
  const { data: profile } = await db
    .from("profiles")
    .select("id, team_name, active")
    .eq("id", profileId)
    .maybeSingle();
  if (!profile || !profile.active) {
    return json({ error: "Account non attivo" }, 403);
  }

  // Registra il test in outbox: audit + limite 1/minuto via dedupe.
  const minuteBucket = Math.floor(Date.now() / 60000);
  const { data: inserted, error: insertError } = await db
    .from("notification_outbox")
    .insert({
      profile_id: profileId,
      category: "test",
      title: "Notifica di prova",
      body: `Le notifiche push del Portale FANTA CASTRONUOVO ` +
        `funzionano su questo dispositivo (${profile.team_name}).`,
      url: "dashboard.html",
      tag: "push-test",
      ttl_seconds: 600,
      urgency: "high",
      dedupe_key: `test:${profileId}:${minuteBucket}`,
      scheduled_for: new Date().toISOString(),
    })
    .select("*")
    .single();
  if (insertError) {
    if (insertError.code === "23505") {
      return json(
        { error: "Prova già inviata: attendi un minuto e riprova." },
        429,
      );
    }
    return json({ error: `Outbox: ${insertError.message}` }, 500);
  }

  // Claim atomico della sola riga di test (se il cron la prende prima,
  // risponde "in coda" e la invierà lui entro un minuto).
  const { data: claimed } = await db
    .from("notification_outbox")
    .update({
      status: "sending",
      attempts: 1,
      claimed_at: new Date().toISOString(),
    })
    .eq("id", inserted.id)
    .eq("status", "pending")
    .select("*")
    .maybeSingle();
  if (!claimed) {
    return json({ ok: true, queued: true });
  }
  try {
    const summary = await processRows(db, [claimed as OutboxRow]);
    if (summary.skipped > 0) {
      return json({
        ok: false,
        error: "Nessuna subscription attiva su questo account: " +
          "attiva prima le notifiche su questo dispositivo.",
        ...summary,
      });
    }
    return json({ ok: summary.sent > 0, ...summary });
  } catch (error) {
    console.error("push-sender test:", error);
    return json(
      { error: error instanceof Error ? error.message : "Errore sender" },
      500,
    );
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json({ error: "Metodo non consentito" }, 405);
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = await req.json();
  } catch {
    return json({ error: "JSON non valido" }, 400);
  }

  if (payload.action === "dispatch") {
    const provided = req.headers.get("x-push-secret") ?? "";
    if (
      !PUSH_SENDER_SECRET ||
      !(await timingSafeEqual(provided, PUSH_SENDER_SECRET))
    ) {
      return json({ error: "Secret non valido" }, 401);
    }
    return handleDispatch(payload.limit);
  }
  if (payload.action === "test") {
    return handleTest(req);
  }
  return json({ error: "Azione sconosciuta" }, 400);
});
