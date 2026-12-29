# v41 — Notifiche push PWA: istruzioni backend

Backend delle notifiche push del Portale FANTA CASTRONUOVO.
File coinvolti:

- `supabase/v41-pwa-notifiche-push.sql` — migrazione idempotente
  (tabelle, RLS, RPC, trigger, controlli schedulati, job pg_cron);
- `supabase/functions/push-sender/index.ts` — Edge Function che invia
  le notifiche Web Push (VAPID) leggendo la coda `notification_outbox`.

Il frontend (service worker, pulsante "Attiva notifiche", preferenze
in UI, chiave pubblica VAPID in `config.js`) è un lavoro separato:
il contratto che deve usare è in fondo a questo file.

## Come funziona

```
evento sul portale (interesse, asta, acquisto, ...)
  └─ trigger SQL ─> notification_outbox   (dedupe, preferenze rispettate)
pg_cron ogni 5 min: push_run_scheduled_checks()
  └─ promemoria asta SOLO 10 minuti prima, acquisto diretto
     disponibile, apertura acquisti 01/01/2027, limite 5/5
pg_cron ogni minuto: push_invoke_sender()
  └─ se c'è qualcosa di dovuto, chiama via pg_net l'Edge Function
     push-sender con header x-push-secret (letto da Vault)
Edge Function push-sender
  └─ claim atomico della coda, invio Web Push a tutti i dispositivi
     attivi della società, rimozione endpoint morti (404/410),
     esito sent / skipped / failed con retry a backoff
```

Promemoria asta: **unico, 10 minuti prima** dell'inizio programmato.
Nessun promemoria a 1 ora né a 15 minuti (decisione 2026-12-29).
Se l'asta viene spostata/annullata/inizia prima, il promemoria in
coda viene scartato (`skipped`) e, in caso di spostamento, ne viene
accodato uno nuovo per la nuova data.

Se sender/secret/pg_net non sono ancora configurati, le notifiche
restano `pending` in outbox e nulla si rompe sul portale: partiranno
appena il sender è attivo (entro la loro TTL) oppure restano come
audit. I trigger di notifica sono protetti: un loro errore non fa
mai fallire interessi, aste o acquisti.

## Eventi notificati

| Evento | Destinatari | Categoria |
|---|---|---|
| Nuovo interesse su un giocatore | altre società interessate | `interessi_nuovo` |
| Passaggio unico → multi interesse | ex unico interessato | `interessi_unico_perso` |
| Asta programmata (auto/manuale/proposta/ripetuta) | interessati + partecipanti | `aste_programmata` |
| Asta spostata / annullata | interessati + partecipanti | `aste_cambio_data` |
| Nuovo partecipante (rientro con interesse vecchio) | altri partecipanti | `aste_partecipante` (off di default) |
| **Promemoria 10 minuti prima** | partecipanti/interessati con posto acquisti libero | `promemoria_10min` |
| Asta iniziata | partecipanti attivi | `live_iniziata` |
| Offerta superata (outbid) | precedente leader | `live_outbid` |
| Asta conclusa, da validare | partecipanti + SUPER ADMIN | `live_conclusa` |
| Asta validata / non validata | partecipanti | `live_validazione` |
| Acquisto diretto disponibile | unico interessato eleggibile | `acquisti_diretto_disponibile` |
| Acquisto diretto fatto / revocato | società + SUPER ADMIN (fatto) | `acquisti_conferma` |
| Limite acquisti raggiunto (5/5) | società | `acquisti_limite` |
| Apertura acquisti 01/01/2027 (una tantum) | tutti i profili attivi | `annunci_mercato` |

Chi compie l'azione non si autonotifica. Ogni evento ha una
`dedupe_key` deterministica: la stessa notifica non viene mai
accodata due volte per la stessa società.

## Passaggi di attivazione (in ordine)

### 1. Genera le chiavi VAPID (una sola volta)

Sul computer, in un terminale:

```bash
npx web-push generate-vapid-keys --json
```

Output: `{"publicKey":"B...","privateKey":"..."}`.

- `publicKey` → andrà nel frontend (`config.js`, è pubblica) **e**
  nei secret dell'Edge Function come `VAPID_PUBLIC_KEY`;
- `privateKey` → **solo** nei secret dell'Edge Function come
  `VAPID_PRIVATE_KEY`. Mai nel repo, mai nel frontend, mai in chat.

⚠️ Se in futuro rigeneri le chiavi VAPID, tutte le subscription
esistenti smettono di funzionare e ogni dispositivo deve
ri-sottoscriversi. Generale una volta e conservale.

### 2. Genera il secret condiviso database ↔ Edge Function

Una stringa casuale lunga, ad esempio:

```bash
openssl rand -hex 32
```

Lo stesso valore va in due posti (passi 4 e 5): Vault del database
(nome `push_sender_secret`) e secret dell'Edge Function
(nome `PUSH_SENDER_SECRET`). Non va nel repo né in chat.

### 3. Esegui la migrazione SQL

Supabase Dashboard → **SQL Editor** → incolla tutto
`supabase/v41-pwa-notifiche-push.sql` → **Run**.

Prerequisito: portale v40 già applicato (schema, aste, mercato,
acquisti-limite-5, v38). La migrazione è idempotente: rieseguirla
non duplica tabelle, trigger né job.

Se compaiono **warning** su `pg_cron`/`pg_net` non creabili da SQL:
Dashboard → **Database → Extensions** → abilita `pg_cron` e
`pg_net`, poi riesegui la migrazione (creerà i due job).

Verifica job creati:

```sql
select jobname, schedule, active from cron.job
 where jobname like 'push-%';
-- attesi: push-reminders (*/5 * * * *), push-sender-dispatch (* * * * *)
```

### 4. Salva il secret in Vault (lato database)

SQL Editor, sostituendo il valore generato al passo 2:

```sql
select vault.create_secret(
  'INCOLLA_QUI_IL_SECRET',
  'push_sender_secret',
  'Secret condiviso pg_net -> Edge Function push-sender (v41)'
);
```

Se il secret esiste già e va cambiato:

```sql
select vault.update_secret(id, 'NUOVO_VALORE')
  from vault.secrets where name = 'push_sender_secret';
```

Verifica (mostra solo il nome, non il valore):

```sql
select name, created_at from vault.secrets
 where name = 'push_sender_secret';
```

### 5. Secret e deploy dell'Edge Function

Dashboard → **Edge Functions** → crea la funzione **`push-sender`**
e incolla il contenuto di `supabase/functions/push-sender/index.ts`.

**Importante:** nelle impostazioni della funzione disattiva
**Verify JWT** (la chiama pg_net senza JWT utente; l'autenticazione
è l'header `x-push-secret` verificato dentro la funzione, e l'azione
`test` verifica da sé il JWT dell'utente).

Secret da impostare (Dashboard → Edge Functions → Secrets, oppure
nella pagina della funzione; nomi esatti):

| Nome | Valore |
|---|---|
| `VAPID_PUBLIC_KEY` | publicKey del passo 1 |
| `VAPID_PRIVATE_KEY` | privateKey del passo 1 |
| `VAPID_SUBJECT` | es. `mailto:serviziomolitura@frantoiococchiarale.it` oppure un URL `https://...` |
| `PUSH_SENDER_SECRET` | stesso valore salvato in Vault al passo 4 |
| `PUSH_ICON_URL` | opzionale, default `assets/portale-interattivo-icon.jpg` |
| `PUSH_BADGE_URL` | opzionale, default `assets/portale-interattivo-icon.jpg` |

`SUPABASE_URL` e le chiavi service/anon sono fornite da Supabase
automaticamente: non vanno impostate a mano.

Alternativa CLI (se la usi): `supabase functions deploy push-sender
--no-verify-jwt --project-ref epjtumsfjqtubhunoani` e
`supabase secrets set NOME=valore --project-ref epjtumsfjqtubhunoani`
(attenzione: i valori in riga di comando finiscono nella cronologia
della shell; la Dashboard è preferibile per le chiavi).

### 6. Frontend (lavoro separato, prerequisito per ricevere)

Senza frontend nessuno si sottoscrive e l'outbox segnerà `skipped`
(`no_active_subscription`): è il comportamento atteso finché la PWA
non è pronta. Contratto in fondo al file.

## Verifiche dopo l'attivazione

Controlli schedulati e invocazione sender a mano (SQL Editor):

```sql
select public.push_run_scheduled_checks();
select public.push_invoke_sender();
-- 'nessuna notifica dovuta' = ok, coda vuota
-- 'secret Vault ... mancante' = manca il passo 4
-- 'sender invocato, request_id=...' = chiamata partita
```

Notifica di prova accodata a mano al SUPER ADMIN (serve almeno una
subscription attiva sul suo account, creata dal frontend):

```sql
select public.enqueue_notification(
  (select id from public.profiles where role = 'super_admin' limit 1),
  'test', 'Prova push', 'Se la leggi, il backend v41 funziona.',
  'dashboard.html',
  'manual-test:' || extract(epoch from now())::bigint::text);
select public.push_invoke_sender();
```

Stato coda ed esiti recenti:

```sql
select status, count(*) from public.notification_outbox
 group by status order by status;
select created_at, category, title, status, attempts, error
  from public.notification_outbox order by created_at desc limit 20;
select profile_id, count(*) as dispositivi
  from public.push_subscriptions where enabled group by profile_id;
```

Risposte HTTP di pg_net verso il sender (debug):

```sql
select id, status_code, created
  from net._http_response order by created desc limit 10;
```

Log Edge Function: Dashboard → Edge Functions → `push-sender` → Logs.

## Se pg_net o Vault non sono disponibili

Il design resta valido, cambia solo chi chiama il sender:

1. **Cron esterno** (qualsiasi servizio cron HTTP, o un piccolo
   script): ogni minuto `POST
   https://epjtumsfjqtubhunoani.supabase.co/functions/v1/push-sender`
   con header `x-push-secret: <PUSH_SENDER_SECRET>` e body
   `{"action":"dispatch","limit":50}`. In questo caso disattiva il
   job SQL: `select cron.unschedule('push-sender-dispatch');`
   Il job `push-reminders` (controlli ogni 5 minuti, promemoria
   -10 minuti incluso) resta in pg_cron: se manca anche pg_cron,
   il cron esterno deve chiamare anche una RPC… che però non è
   esposta ai client per sicurezza: in quel caso va prima abilitato
   pg_cron da Dashboard (Database → Extensions).
2. **Nessun sender**: le notifiche restano `pending` in outbox,
   visibili al SUPER ADMIN, senza effetti sul portale.

## Spegnimento / rollback rapido

```sql
select cron.unschedule('push-sender-dispatch');
select cron.unschedule('push-reminders');
update public.notification_outbox
   set status = 'skipped', error = 'disabled_manually'
 where status in ('pending', 'sending');
```

Questo ferma invii e accodamenti schedulati; i trigger continuano ad
accodare (righe `pending` innocue). Per fermare anche quelli senza
cancellare nulla: `update public.notification_preferences set
interessi_nuovo=false, ...` (tutte le colonne a false) oppure
`drop trigger zz_push_*` sulle rispettive tabelle.

## Contratto per il frontend PWA

- `config.js`: aggiungere la chiave pubblica, es.
  `VAPID_PUBLIC_KEY: "B..."` (è pubblica, può stare nel repo).
- Sottoscrizione (da gesto utente, dopo permesso notifiche):
  `registration.pushManager.subscribe({ userVisibleOnly: true,
  applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) })`,
  poi RPC `push_subscribe(p_endpoint, p_p256dh, p_auth,
  p_user_agent, p_device_label)` con `endpoint` e chiavi da
  `subscription.toJSON().keys`. Il profilo è dedotto da `auth.uid()`
  (`profiles.id = auth.users.id`): non passare profile_id.
- Disattivazione su questo dispositivo: RPC
  `push_unsubscribe(p_endpoint)` + `subscription.unsubscribe()`.
- Stato dispositivi propri: `select` su `push_subscriptions`
  (RLS: solo proprie; SUPER ADMIN vede tutte).
- Preferenze: RPC `notification_preferences_get()` e
  `notification_preferences_update(p_prefs jsonb)` con chiavi
  boolean: `interessi_nuovo`, `interessi_unico_perso`,
  `aste_programmata`, `aste_cambio_data`, `aste_partecipante`,
  `promemoria_10min`, `live_iniziata`, `live_outbid`,
  `live_conclusa`, `live_validazione`,
  `acquisti_diretto_disponibile`, `acquisti_conferma`,
  `acquisti_limite`, `annunci_mercato`.
  Raggruppamento UI suggerito: Interessi / Aste / Promemoria
  (10 minuti) / Live / Acquisti / Annunci.
- Notifica di prova: `POST {SUPABASE_URL}/functions/v1/push-sender`
  con header `Authorization: Bearer <access_token sessione>`,
  `apikey: <publishable key>`, body `{"action":"test"}`.
  Risposta `{ok:true,...}` oppure errore leggibile (es. nessuna
  subscription attiva, prova già inviata nell'ultimo minuto).
- Payload push ricevuto dal service worker (JSON):
  `{ title, body, url, icon, badge, tag, category, notificationId,
  timestamp }`. `url` è un percorso relativo del portale
  (`aste.html`, `svincolati.html`, `acquisti.html`,
  `dashboard.html`): il service worker deve risolverlo rispetto allo
  scope della registrazione (il portale è in una sottopagina GitHub
  Pages) sia per `icon`/`badge` sia al click
  (`clients.openWindow(new URL(url, registration.scope))` o focus di
  una finestra già aperta). Usare `tag` in `showNotification` così le
  notifiche della stessa asta si sostituiscono invece di accumularsi.
- `pushsubscriptionchange`: ri-sottoscrivere e richiamare
  `push_subscribe` (l'upsert su endpoint aggiorna la riga).
- iOS/iPadOS: le push web richiedono iOS 16.4+ **e** PWA aggiunta
  alla schermata Home; da Safari in scheda normale non arrivano.
  Android/desktop Chrome/Edge/Firefox: funzionano anche senza
  installazione, previo permesso.

## Note e rischi noti

- SQL ed Edge Function sono stati scritti sopra lo schema reale v40
  ma **non eseguiti** su un database di prova in questa sede: la
  prima esecuzione va fatta in SQL Editor leggendo eventuali errori
  (la migrazione è idempotente e rieseguibile dopo una correzione).
  La crittografia Web Push (RFC 8291 aes128gcm + JWT VAPID ES256)
  è stata verificata in locale con roundtrip cifratura/decifratura
  e verifica firma, ma non contro un vero push service
  (FCM/Mozilla/Apple): la prova `test` end-to-end resta necessaria.
- `push_invoke_sender` contiene l'URL del progetto
  `epjtumsfjqtubhunoani` (da `config.js`): se il progetto cambia,
  aggiornare quella costante nella funzione.
- Il sender viene invocato ogni minuto **solo se** ci sono notifiche
  dovute: a coda vuota nessuna chiamata HTTP e nessun costo.
- Retry: massimo 5 tentativi con backoff 1/5/15/60 minuti;
  endpoint 404/410 rimossi subito; errori 400/401/403 (di solito
  VAPID errate) marcano `failed` senza retry infiniti.
- L'outbox conserva 90 giorni di storico (pulizia automatica nel
  job ogni 5 minuti) ed è leggibile solo dal SUPER ADMIN.
