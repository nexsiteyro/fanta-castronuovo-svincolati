-- FANTA CASTRONUOVO - v41: notifiche push PWA (backend)
-- Migrazione idempotente da eseguire in Supabase > SQL Editor DOPO:
--   schema.sql, policies.sql, aste.sql, mercato-aste-2027.sql,
--   acquisti-limite-5.sql, aste-automatiche-previsioni.sql,
--   v30-*.sql, v36-*.sql, v37-*.sql, v38-aste-giorni-senza-serie-a.sql
-- (cioè sopra il portale v40). Non modifica tabelle/regole esistenti:
-- aggiunge solo tabelle, RPC, trigger di notifica e due job pg_cron.
-- Istruzioni complete: supabase/v41-ISTRUZIONI.md
--
-- Architettura:
--   evento (trigger / controllo schedulato)
--     -> public.notification_outbox (dedupe_key unica, preferenze rispettate)
--     -> pg_cron ogni minuto: public.push_invoke_sender()
--          chiama via pg_net l'Edge Function "push-sender"
--          con header x-push-secret letto da Supabase Vault
--     -> Edge Function invia Web Push (VAPID) alle subscription attive,
--          rimuove endpoint 404/410, marca sent/failed/skipped.
-- Se pg_net/Vault/secret mancano, le notifiche restano "pending" in
-- outbox senza rompere nulla: verranno inviate appena il sender parte
-- (entro la TTL) oppure possono essere scartate dal SUPER ADMIN.
--
-- Promemoria asta: SOLO 10 minuti prima (decisione ste 2026-12-29).
-- Nessun promemoria a 1 ora né a 15 minuti.
--
-- Sicurezza:
-- * profiles.id = auth.users.id (schema.sql): auth.uid() È il profile_id.
-- * push_subscriptions / notification_preferences: RLS "solo proprie",
--   SUPER ADMIN lettura/gestione. Scrittura consigliata via RPC
--   push_subscribe / push_unsubscribe / notification_preferences_update.
-- * notification_outbox: nessuna lettura/scrittura client; solo
--   SUPER ADMIN in lettura, service_role (Edge Function) in gestione.
-- * enqueue_notification e i trigger sono interni (revoke a
--   public/anon/authenticated): un client non può accodare notifiche
--   per altri. Ogni trigger è protetto da exception handler: un errore
--   di notifica NON deve mai far fallire interessi/aste/acquisti.
-- * Nessuna chiave/secret in questo file: VAPID e PUSH_SENDER_SECRET
--   vivono solo nei secret dell'Edge Function e in Vault.

-- ------------------------------------------------------------ estensioni
create extension if not exists pgcrypto;

-- pg_cron è già creato da mercato-aste-2027.sql; pg_net serve per
-- chiamare l'Edge Function. Se la creazione fallisce (permessi/piano),
-- la migrazione prosegue e restano valide le alternative documentate
-- in v41-ISTRUZIONI.md (abilitazione da Dashboard > Database >
-- Extensions, oppure cron esterno che chiama il sender).
do $$
begin
  begin
    create extension if not exists pg_cron;
  exception when others then
    raise warning 'v41: pg_cron non creabile da SQL (%). Abilitalo da Dashboard > Database > Extensions.', sqlerrm;
  end;
  begin
    create extension if not exists pg_net;
  exception when others then
    raise warning 'v41: pg_net non creabile da SQL (%). Abilitalo da Dashboard > Database > Extensions.', sqlerrm;
  end;
end;
$$;

-- ------------------------------------------------------- push_subscriptions
-- Una riga per dispositivo/browser sottoscritto. endpoint è unico a
-- livello globale: se lo stesso dispositivo fa login con un'altra
-- società, push_subscribe riassegna la riga al nuovo profilo.
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique
    check (endpoint like 'https://%' and length(endpoint) between 20 and 2048),
  p256dh text not null check (length(p256dh) between 20 and 512),
  auth text not null check (length(auth) between 8 and 512),
  user_agent text check (user_agent is null or length(user_agent) <= 512),
  device_label text check (device_label is null or length(device_label) <= 120),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index if not exists push_subscriptions_profile_idx
  on public.push_subscriptions(profile_id) where enabled = true;

drop trigger if exists push_subscriptions_set_updated_at
  on public.push_subscriptions;
create trigger push_subscriptions_set_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

-- ------------------------------------------------- notification_preferences
-- Una riga per profilo. Le colonne sono le "categorie" accettate da
-- enqueue_notification (stesso nome). Raggruppamento per la UI:
--   Interessi : interessi_nuovo, interessi_unico_perso
--   Aste      : aste_programmata, aste_cambio_data, aste_partecipante
--   Promemoria: promemoria_10min (unico promemoria, 10 minuti prima)
--   Live      : live_iniziata, live_outbid, live_conclusa, live_validazione
--   Acquisti  : acquisti_diretto_disponibile, acquisti_conferma,
--               acquisti_limite
--   Annunci   : annunci_mercato
-- Default sensati: tutto attivo tranne aste_partecipante (rumorosa:
-- i partecipanti sono sincronizzati dagli interessi, già notificati).
create table if not exists public.notification_preferences (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  interessi_nuovo boolean not null default true,
  interessi_unico_perso boolean not null default true,
  aste_programmata boolean not null default true,
  aste_cambio_data boolean not null default true,
  aste_partecipante boolean not null default false,
  promemoria_10min boolean not null default true,
  live_iniziata boolean not null default true,
  live_outbid boolean not null default true,
  live_conclusa boolean not null default true,
  live_validazione boolean not null default true,
  acquisti_diretto_disponibile boolean not null default true,
  acquisti_conferma boolean not null default true,
  acquisti_limite boolean not null default true,
  annunci_mercato boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists notification_preferences_set_updated_at
  on public.notification_preferences;
create trigger notification_preferences_set_updated_at
  before update on public.notification_preferences
  for each row execute function public.set_updated_at();

-- Preferenze di default per i profili già esistenti.
insert into public.notification_preferences(profile_id)
select id from public.profiles
on conflict (profile_id) do nothing;

-- ------------------------------------------------------- notification_outbox
-- Coda di invio. status: pending -> sending (claim atomico del sender)
-- -> sent | skipped (nessuna subscription attiva / evento superato)
-- | failed (tentativi esauriti) ; un fallimento temporaneo torna
-- pending con next_attempt_at (backoff gestito dal sender).
create table if not exists public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  category text not null check (category in (
    'interessi_nuovo', 'interessi_unico_perso',
    'aste_programmata', 'aste_cambio_data', 'aste_partecipante',
    'promemoria_10min',
    'live_iniziata', 'live_outbid', 'live_conclusa', 'live_validazione',
    'acquisti_diretto_disponibile', 'acquisti_conferma', 'acquisti_limite',
    'annunci_mercato', 'test'
  )),
  title text not null check (length(title) between 1 and 160),
  body text not null check (length(body) between 1 and 500),
  url text not null default 'dashboard.html'
    check (length(url) between 1 and 512),
  tag text check (tag is null or length(tag) <= 128),
  ttl_seconds integer not null default 86400
    check (ttl_seconds between 60 and 604800),
  urgency text not null default 'normal'
    check (urgency in ('low', 'normal', 'high')),
  dedupe_key text not null unique check (length(dedupe_key) between 1 and 256),
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0 check (attempts >= 0),
  scheduled_for timestamptz not null default now(),
  next_attempt_at timestamptz,
  claimed_at timestamptz,
  sent_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists notification_outbox_due_idx
  on public.notification_outbox(status, scheduled_for)
  where status in ('pending', 'sending');
create index if not exists notification_outbox_profile_idx
  on public.notification_outbox(profile_id, created_at desc);

drop trigger if exists notification_outbox_set_updated_at
  on public.notification_outbox;
create trigger notification_outbox_set_updated_at
  before update on public.notification_outbox
  for each row execute function public.set_updated_at();

-- --------------------------------------------------------------------- RLS
alter table public.push_subscriptions enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.notification_outbox enable row level security;

revoke all on public.push_subscriptions,
  public.notification_preferences, public.notification_outbox
  from anon, authenticated;
grant select, insert, update, delete
  on public.push_subscriptions, public.notification_preferences
  to authenticated;
-- Outbox: al client solo SELECT (e la policy la limita al SUPER ADMIN).
grant select on public.notification_outbox to authenticated;
grant select, insert, update, delete
  on public.push_subscriptions, public.notification_preferences,
     public.notification_outbox
  to service_role;

-- push_subscriptions: proprie, oppure SUPER ADMIN.
drop policy if exists push_subscriptions_select_own_or_super
  on public.push_subscriptions;
create policy push_subscriptions_select_own_or_super
  on public.push_subscriptions
  for select to authenticated
  using (profile_id = auth.uid() or public.is_super_admin());

drop policy if exists push_subscriptions_insert_own
  on public.push_subscriptions;
create policy push_subscriptions_insert_own
  on public.push_subscriptions
  for insert to authenticated
  with check (profile_id = auth.uid() and public.is_active_user());

drop policy if exists push_subscriptions_update_own_or_super
  on public.push_subscriptions;
create policy push_subscriptions_update_own_or_super
  on public.push_subscriptions
  for update to authenticated
  using (profile_id = auth.uid() or public.is_super_admin())
  with check (profile_id = auth.uid() or public.is_super_admin());

drop policy if exists push_subscriptions_delete_own_or_super
  on public.push_subscriptions;
create policy push_subscriptions_delete_own_or_super
  on public.push_subscriptions
  for delete to authenticated
  using (profile_id = auth.uid() or public.is_super_admin());

-- notification_preferences: proprie, oppure SUPER ADMIN.
drop policy if exists notification_preferences_select_own_or_super
  on public.notification_preferences;
create policy notification_preferences_select_own_or_super
  on public.notification_preferences
  for select to authenticated
  using (profile_id = auth.uid() or public.is_super_admin());

drop policy if exists notification_preferences_insert_own_or_super
  on public.notification_preferences;
create policy notification_preferences_insert_own_or_super
  on public.notification_preferences
  for insert to authenticated
  with check (
    (profile_id = auth.uid() and public.is_active_user())
    or public.is_super_admin()
  );

drop policy if exists notification_preferences_update_own_or_super
  on public.notification_preferences;
create policy notification_preferences_update_own_or_super
  on public.notification_preferences
  for update to authenticated
  using (profile_id = auth.uid() or public.is_super_admin())
  with check (profile_id = auth.uid() or public.is_super_admin());

drop policy if exists notification_preferences_delete_own_or_super
  on public.notification_preferences;
create policy notification_preferences_delete_own_or_super
  on public.notification_preferences
  for delete to authenticated
  using (profile_id = auth.uid() or public.is_super_admin());

-- notification_outbox: lettura SOLO SUPER ADMIN (audit). Nessuna
-- policy di insert/update/delete: scrive solo il backend
-- (trigger/RPC security definer e service_role del sender).
drop policy if exists notification_outbox_select_super
  on public.notification_outbox;
create policy notification_outbox_select_super
  on public.notification_outbox
  for select to authenticated
  using (public.is_super_admin());

-- ------------------------------------------------------------ enqueue core
-- La categoria È il nome della colonna preferenza. 'test' è sempre
-- consentita (la chiede l'utente stesso). Profilo assente/disattivato
-- o preferenza spenta -> nessuna riga, ritorna null.
-- Se la riga preferenze manca valgono i default della tabella
-- (aste_partecipante spenta, tutto il resto acceso).
create or replace function public.push_preference_enabled(
  p_profile_id uuid,
  p_category text
) returns boolean
language sql stable security definer set search_path = public
as $$
  select case p_category
    when 'test' then true
    when 'interessi_nuovo' then coalesce(p.interessi_nuovo, true)
    when 'interessi_unico_perso' then coalesce(p.interessi_unico_perso, true)
    when 'aste_programmata' then coalesce(p.aste_programmata, true)
    when 'aste_cambio_data' then coalesce(p.aste_cambio_data, true)
    when 'aste_partecipante' then coalesce(p.aste_partecipante, false)
    when 'promemoria_10min' then coalesce(p.promemoria_10min, true)
    when 'live_iniziata' then coalesce(p.live_iniziata, true)
    when 'live_outbid' then coalesce(p.live_outbid, true)
    when 'live_conclusa' then coalesce(p.live_conclusa, true)
    when 'live_validazione' then coalesce(p.live_validazione, true)
    when 'acquisti_diretto_disponibile'
      then coalesce(p.acquisti_diretto_disponibile, true)
    when 'acquisti_conferma' then coalesce(p.acquisti_conferma, true)
    when 'acquisti_limite' then coalesce(p.acquisti_limite, true)
    when 'annunci_mercato' then coalesce(p.annunci_mercato, true)
    else false
  end
  from (select 1) as dummy
  left join public.notification_preferences p
    on p.profile_id = p_profile_id;
$$;
revoke all on function public.push_preference_enabled(uuid, text)
  from public, anon, authenticated;

-- Accoda una notifica rispettando preferenze e dedupe.
-- Ritorna l'id della riga creata, oppure null se: profilo non attivo,
-- preferenza spenta, o dedupe_key già presente (evento già notificato).
-- INTERNA: non eseguibile dai client (vedi revoke sotto).
create or replace function public.enqueue_notification(
  p_profile_id uuid,
  p_category text,
  p_title text,
  p_body text,
  p_url text,
  p_dedupe_key text,
  p_scheduled_for timestamptz default now(),
  p_tag text default null,
  p_ttl_seconds integer default 86400,
  p_urgency text default 'normal'
) returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_profile_id is null or p_dedupe_key is null then
    return null;
  end if;
  if not exists (
    select 1 from public.profiles
     where id = p_profile_id and active = true
  ) then
    return null;
  end if;
  if not public.push_preference_enabled(p_profile_id, p_category) then
    return null;
  end if;
  insert into public.notification_outbox(
    profile_id, category, title, body, url, tag,
    ttl_seconds, urgency, dedupe_key, scheduled_for)
  values (
    p_profile_id, p_category,
    left(btrim(p_title), 160), left(btrim(p_body), 500),
    coalesce(nullif(btrim(p_url), ''), 'dashboard.html'),
    nullif(left(btrim(coalesce(p_tag, '')), 128), ''),
    least(greatest(coalesce(p_ttl_seconds, 86400), 60), 604800),
    case when p_urgency in ('low', 'normal', 'high')
         then p_urgency else 'normal' end,
    left(p_dedupe_key, 256),
    coalesce(p_scheduled_for, now()))
  on conflict (dedupe_key) do nothing
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.enqueue_notification(
  uuid, text, text, text, text, text, timestamptz, text, integer, text)
  from public, anon, authenticated;

-- Formattazione data/ora Europe/Rome per i testi (date sempre precise).
create or replace function public.push_fmt_rome(p_at timestamptz)
returns text
language sql immutable security definer set search_path = public
as $$
  select to_char(p_at at time zone 'Europe/Rome', 'DD/MM/YYYY HH24:MI');
$$;
revoke all on function public.push_fmt_rome(timestamptz)
  from public, anon, authenticated;

-- ------------------------------------------------------------ RPC client
-- Registra/aggiorna la subscription del dispositivo corrente.
-- profiles.id = auth.users.id, quindi il profilo è auth.uid().
-- Upsert su endpoint: stesso dispositivo con altra società loggata ->
-- la riga passa al nuovo profilo (chi possiede endpoint+chiavi è il
-- dispositivo). Ritorna id e stato per la UI.
create or replace function public.push_subscribe(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null,
  p_device_label text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_profile public.profiles;
  v_row public.push_subscriptions;
begin
  if auth.uid() is null then
    raise exception 'Non autenticato.' using errcode = '42501';
  end if;
  select * into v_profile from public.profiles where id = auth.uid();
  if not found or not v_profile.active then
    raise exception 'Account non attivo.' using errcode = '42501';
  end if;
  if p_endpoint is null or p_endpoint not like 'https://%'
     or length(p_endpoint) > 2048
     or coalesce(length(p_p256dh), 0) < 20
     or coalesce(length(p_auth), 0) < 8 then
    raise exception 'Subscription non valida.';
  end if;

  insert into public.push_subscriptions(
    profile_id, endpoint, p256dh, auth, user_agent, device_label,
    enabled, last_seen_at)
  values (
    v_profile.id, btrim(p_endpoint), btrim(p_p256dh), btrim(p_auth),
    nullif(left(btrim(coalesce(p_user_agent, '')), 512), ''),
    nullif(left(btrim(coalesce(p_device_label, '')), 120), ''),
    true, now())
  on conflict (endpoint) do update set
    profile_id = excluded.profile_id,
    p256dh = excluded.p256dh,
    auth = excluded.auth,
    user_agent = coalesce(excluded.user_agent,
                           public.push_subscriptions.user_agent),
    device_label = coalesce(excluded.device_label,
                             public.push_subscriptions.device_label),
    enabled = true,
    last_seen_at = now()
  returning * into v_row;

  -- Assicura la riga preferenze (default) per la UI.
  insert into public.notification_preferences(profile_id)
  values (v_profile.id)
  on conflict (profile_id) do nothing;

  return jsonb_build_object(
    'id', v_row.id, 'profile_id', v_row.profile_id,
    'enabled', v_row.enabled, 'device_label', v_row.device_label);
end;
$$;
revoke all on function public.push_subscribe(text, text, text, text, text)
  from public, anon;
grant execute on function public.push_subscribe(text, text, text, text, text)
  to authenticated;

-- Disattiva (non cancella) la subscription di questo dispositivo.
-- Solo la propria: un endpoint altrui non viene toccato.
create or replace function public.push_unsubscribe(p_endpoint text)
returns boolean
language plpgsql security definer set search_path = public
as $$
declare
  v_count integer;
begin
  if auth.uid() is null then
    raise exception 'Non autenticato.' using errcode = '42501';
  end if;
  update public.push_subscriptions
     set enabled = false, last_seen_at = now()
   where endpoint = btrim(coalesce(p_endpoint, ''))
     and profile_id = auth.uid();
  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;
revoke all on function public.push_unsubscribe(text) from public, anon;
grant execute on function public.push_unsubscribe(text) to authenticated;

-- Preferenze proprie (crea la riga default se manca) come jsonb.
create or replace function public.notification_preferences_get()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_row public.notification_preferences;
begin
  if auth.uid() is null or not public.is_active_user() then
    raise exception 'Account non attivo o non autorizzato.'
      using errcode = '42501';
  end if;
  insert into public.notification_preferences(profile_id)
  values (auth.uid())
  on conflict (profile_id) do nothing;
  select * into v_row from public.notification_preferences
   where profile_id = auth.uid();
  return to_jsonb(v_row) - 'created_at' - 'updated_at';
end;
$$;
revoke all on function public.notification_preferences_get()
  from public, anon;
grant execute on function public.notification_preferences_get()
  to authenticated;

-- Aggiorna le preferenze proprie da jsonb con whitelist di chiavi
-- boolean: chiavi sconosciute ignorate, valori non boolean ignorati.
create or replace function public.notification_preferences_update(
  p_prefs jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_key text;
  v_keys text[] := array[
    'interessi_nuovo', 'interessi_unico_perso',
    'aste_programmata', 'aste_cambio_data', 'aste_partecipante',
    'promemoria_10min',
    'live_iniziata', 'live_outbid', 'live_conclusa', 'live_validazione',
    'acquisti_diretto_disponibile', 'acquisti_conferma', 'acquisti_limite',
    'annunci_mercato'
  ];
begin
  if auth.uid() is null or not public.is_active_user() then
    raise exception 'Account non attivo o non autorizzato.'
      using errcode = '42501';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' then
    raise exception 'Preferenze non valide.';
  end if;
  insert into public.notification_preferences(profile_id)
  values (auth.uid())
  on conflict (profile_id) do nothing;
  foreach v_key in array v_keys loop
    if jsonb_typeof(p_prefs -> v_key) = 'boolean' then
      execute format(
        'update public.notification_preferences set %I = $1 '
        'where profile_id = $2', v_key)
      using (p_prefs ->> v_key)::boolean, auth.uid();
    end if;
  end loop;
  return public.notification_preferences_get();
end;
$$;
revoke all on function public.notification_preferences_update(jsonb)
  from public, anon;
grant execute on function public.notification_preferences_update(jsonb)
  to authenticated;

-- ------------------------------------------------------- claim del sender
-- Solo service_role (Edge Function). Claim atomico con SKIP LOCKED:
-- due invocazioni concorrenti non inviano mai la stessa riga.
-- Riprende anche righe 'sending' bloccate da più di 5 minuti
-- (sender morto a metà). attempts viene incrementato al claim.
create or replace function public.claim_notification_outbox(
  p_limit integer default 50
) returns setof public.notification_outbox
language sql security definer set search_path = public
as $$
  update public.notification_outbox o
     set status = 'sending',
         attempts = o.attempts + 1,
         claimed_at = now(),
         next_attempt_at = null
   where o.id in (
     select id from public.notification_outbox
      where (status = 'pending'
             and coalesce(next_attempt_at, scheduled_for) <= now())
         or (status = 'sending'
             and claimed_at < now() - interval '5 minutes')
      order by coalesce(next_attempt_at, scheduled_for), created_at
      limit least(greatest(coalesce(p_limit, 50), 1), 200)
      for update skip locked
   )
  returning o.*;
$$;
revoke all on function public.claim_notification_outbox(integer)
  from public, anon, authenticated;
grant execute on function public.claim_notification_outbox(integer)
  to service_role;

-- --------------------------------------------------------- helper destinatari
-- Accoda la stessa notifica a un insieme di profili.
-- dedupe_key finale: p_dedupe_prefix || ':' || profile_id
--                    || coalesce(p_dedupe_suffix, '')
create or replace function public.push_enqueue_to_profiles(
  p_profile_ids uuid[],
  p_category text,
  p_title text,
  p_body text,
  p_url text,
  p_dedupe_prefix text,
  p_tag text default null,
  p_ttl_seconds integer default 86400,
  p_urgency text default 'normal',
  p_dedupe_suffix text default '',
  p_scheduled_for timestamptz default now()
) returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_profile_id uuid;
  v_count integer := 0;
begin
  if p_profile_ids is null then return 0; end if;
  foreach v_profile_id in array p_profile_ids loop
    if public.enqueue_notification(
         v_profile_id, p_category, p_title, p_body, p_url,
         p_dedupe_prefix || ':' || v_profile_id::text
           || coalesce(p_dedupe_suffix, ''),
         p_scheduled_for, p_tag, p_ttl_seconds, p_urgency
       ) is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.push_enqueue_to_profiles(
  uuid[], text, text, text, text, text, text, integer, text, text,
  timestamptz) from public, anon, authenticated;

-- Destinatari "asta" secondo modalità:
--   interested         = interessati al giocatore + partecipanti attivi
--   participants_active= soli partecipanti attivi
--   participants_all   = partecipanti attivi o usciti (left)
--   participants_all_super = come sopra + SUPER ADMIN attivi
create or replace function public.push_auction_recipients(
  p_auction_id uuid,
  p_player_id uuid,
  p_mode text,
  p_exclude_profile_id uuid default null
) returns uuid[]
language sql stable security definer set search_path = public
as $$
  select coalesce(array_agg(distinct profile_id), array[]::uuid[])
  from (
    select ap.profile_id
      from public.auction_participants ap
      join public.profiles pr on pr.id = ap.profile_id
     where ap.auction_id = p_auction_id
       and ap.profile_id is not null
       and pr.active = true
       and case
             when p_mode = 'participants_all'
               or p_mode = 'participants_all_super'
               then ap.status in ('active', 'left')
             else ap.status = 'active'
           end
    union
    select i.admin_id
      from public.interests i
      join public.profiles pr on pr.id = i.admin_id
     where p_mode = 'interested'
       and p_player_id is not null
       and i.player_id = p_player_id
       and pr.active = true and pr.role = 'admin'
    union
    select pr.id
      from public.profiles pr
     where p_mode = 'participants_all_super'
       and pr.active = true and pr.role = 'super_admin'
  ) recipients
  where profile_id is distinct from p_exclude_profile_id;
$$;
revoke all on function public.push_auction_recipients(uuid, uuid, text, uuid)
  from public, anon, authenticated;

create or replace function public.push_super_admin_ids()
returns uuid[]
language sql stable security definer set search_path = public
as $$
  select coalesce(array_agg(id), array[]::uuid[])
    from public.profiles
   where active = true and role = 'super_admin';
$$;
revoke all on function public.push_super_admin_ids()
  from public, anon, authenticated;

-- ======================================================================
-- TRIGGER EVENTO
-- Regole comuni:
-- * nome zz_push_* così girano DOPO i trigger esistenti (sync
--   partecipanti, ricalcolo player_market_state, activity log):
--   l'ordine alfabetico dei trigger BEFORE/AFTER è quello di esecuzione;
-- * corpo protetto da exception handler: se l'accodamento fallisce,
--   l'operazione principale (interesse/asta/acquisto) riesce comunque;
-- * dedupe_key deterministiche per evento+destinatario: niente doppioni
--   in caso di retry/ricalcoli;
-- * chi compie l'azione non si autonotifica (auth.uid() escluso dove
--   ha senso; le azioni di sistema/cron hanno auth.uid() null).
-- ======================================================================

-- Nuovo profilo -> riga preferenze default.
create or replace function public.push_profile_created_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  begin
    insert into public.notification_preferences(profile_id)
    values (new.id)
    on conflict (profile_id) do nothing;
  exception when others then
    raise warning 'v41 push profile prefs: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_profile_created_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_profile_prefs on public.profiles;
create trigger zz_push_profile_prefs
  after insert on public.profiles
  for each row execute function public.push_profile_created_trigger();

-- Nuovo interesse -> altre società interessate allo stesso giocatore.
-- Anti-doppione: se con questo interesse si passa da 1 a 2 interessati,
-- l'unica società precedente NON riceve "nuovo interesse" ma solo
-- "unico perso" dal trigger su player_market_state.
create or replace function public.push_interest_insert_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_name text;
  v_team_name text;
  v_recipients uuid[];
begin
  begin
    select name into v_player_name
      from public.players where id = new.player_id;
    select team_name into v_team_name
      from public.profiles where id = new.admin_id;
    select coalesce(array_agg(i.admin_id), array[]::uuid[])
      into v_recipients
      from public.interests i
      join public.profiles pr on pr.id = i.admin_id
     where i.player_id = new.player_id
       and i.admin_id <> new.admin_id
       and pr.active = true and pr.role = 'admin'
       -- con esattamente 2 interessi totali l'altro era l'unico:
       -- lo avvisa solo il trigger "unico perso".
       and (select count(*) from public.interests i2
             where i2.player_id = new.player_id) > 2;
    perform public.push_enqueue_to_profiles(
      v_recipients,
      'interessi_nuovo',
      'Nuovo interesse su ' || coalesce(v_player_name, 'un giocatore'),
      coalesce(v_team_name, 'Una società')
        || ' ha manifestato interesse per '
        || coalesce(v_player_name, 'un giocatore') || '.',
      'svincolati.html',
      'interest-new:' || new.id::text,
      'player-' || new.player_id::text,
      86400, 'normal');
  exception when others then
    raise warning 'v41 push interest: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_interest_insert_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_interest_insert on public.interests;
create trigger zz_push_interest_insert
  after insert on public.interests
  for each row execute function public.push_interest_insert_trigger();

-- player_market_state: unico -> multi (l'ex unico perde l'esclusiva e
-- l'acquisto diretto non è più possibile: si va ad asta).
-- Solo UPDATE: l'inizializzazione degli stati non notifica nessuno.
create or replace function public.push_player_state_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_player_name text;
begin
  begin
    if old.interest_count = 1
       and old.single_profile_id is not null
       and new.interest_count >= 2 then
      select name into v_player_name
        from public.players where id = new.player_id;
      perform public.enqueue_notification(
        old.single_profile_id,
        'interessi_unico_perso',
        'Non sei più l''unico su '
          || coalesce(v_player_name, 'un giocatore'),
        'Un''altra società ha manifestato interesse per '
          || coalesce(v_player_name, 'un giocatore')
          || ': niente acquisto diretto, si andrà ad asta.',
        'svincolati.html',
        'single-lost:' || new.player_id::text || ':'
          || old.single_profile_id::text || ':'
          || coalesce(
               extract(epoch from new.multi_since)::bigint::text, '0'),
        now(),
        'player-' || new.player_id::text,
        86400, 'normal');
    end if;
  exception when others then
    raise warning 'v41 push player state: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_player_state_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_player_state on public.player_market_state;
create trigger zz_push_player_state
  after update on public.player_market_state
  for each row execute function public.push_player_state_trigger();

-- Nuovo partecipante asta -> altri partecipanti attivi.
-- I partecipanti sono sincronizzati automaticamente dagli interessi:
-- per non duplicare "nuovo interesse"/"asta programmata" si notifica
-- solo se (a) l'asta esiste già da almeno 2 minuti (non è la creazione
-- dell'elenco iniziale) e (b) l'interesse del nuovo partecipante non è
-- appena stato creato (in quel caso ha già notificato l'interesse):
-- resta il caso reale di rientro/riattivazione con interesse vecchio.
-- Preferenza aste_partecipante spenta di default.
create or replace function public.push_participant_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_auction public.auctions;
  v_recipients uuid[];
begin
  begin
    if new.profile_id is null or new.status <> 'active' then
      return new;
    end if;
    if tg_op = 'UPDATE' and old.status = 'active' then
      return new;
    end if;
    select * into v_auction from public.auctions where id = new.auction_id;
    if not found
       or v_auction.status not in ('scheduled', 'waiting')
       or v_auction.started_at is not null
       or v_auction.created_at > clock_timestamp() - interval '2 minutes'
    then
      return new;
    end if;
    if v_auction.player_id is not null and exists (
      select 1 from public.interests i
       where i.player_id = v_auction.player_id
         and i.admin_id = new.profile_id
         and i.created_at > clock_timestamp() - interval '2 minutes'
    ) then
      return new;
    end if;
    v_recipients := public.push_auction_recipients(
      new.auction_id, v_auction.player_id,
      'participants_active', new.profile_id);
    perform public.push_enqueue_to_profiles(
      v_recipients,
      'aste_partecipante',
      'Nuovo partecipante: ' || v_auction.player_name,
      new.team_name || ' partecipa all''asta di '
        || v_auction.player_name || ' del '
        || public.push_fmt_rome(v_auction.scheduled_at) || '.',
      'aste.html',
      'auction-participant:' || new.id::text,
      'auction-' || new.auction_id::text,
      86400, 'low', ':' || extract(epoch from now())::bigint::text);
  exception when others then
    raise warning 'v41 push participant: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_participant_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_participant_insert
  on public.auction_participants;
create trigger zz_push_participant_insert
  after insert or update of status on public.auction_participants
  for each row execute function public.push_participant_trigger();

-- Aste: creazione, cambio data, annullamento, avvio, conclusione
-- (awaiting_validation), validazione / non validazione.
-- I partecipanti alla creazione non esistono ancora (vengono inseriti
-- subito dopo l'asta): i destinatari "interested" uniscono interessi
-- e partecipanti, quindi coprono entrambi i momenti.
create or replace function public.push_auction_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_recipients uuid[];
begin
  begin
    if tg_op = 'INSERT' then
      if new.status in ('scheduled', 'waiting') then
        v_recipients := public.push_auction_recipients(
          new.id, new.player_id, 'interested',
          coalesce(new.created_by, v_actor));
        perform public.push_enqueue_to_profiles(
          v_recipients,
          'aste_programmata',
          'Asta programmata: ' || new.player_name,
          'L''asta di ' || new.player_name || ' è programmata per il '
            || public.push_fmt_rome(new.scheduled_at) || '.',
          'aste.html',
          'auction-created:' || new.id::text,
          'auction-' || new.id::text,
          86400, 'normal');
      end if;
      return new;
    end if;

    -- UPDATE ------------------------------------------------------------
    -- Cambio data (proposta/spostamento/recupero automatico).
    if old.scheduled_at is distinct from new.scheduled_at
       and old.status in ('scheduled', 'waiting')
       and new.status in ('scheduled', 'waiting')
       and new.started_at is null then
      -- Il promemoria -10min della vecchia data non deve partire.
      update public.notification_outbox
         set status = 'skipped', error = 'auction_rescheduled'
       where status = 'pending'
         and dedupe_key like 'reminder10:' || new.id::text || ':%:'
           || extract(epoch from old.scheduled_at)::bigint::text;
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'interested', v_actor);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'aste_cambio_data',
        'Asta spostata: ' || new.player_name,
        'L''asta di ' || new.player_name || ' si terrà il '
          || public.push_fmt_rome(new.scheduled_at)
          || ' (prima era il '
          || public.push_fmt_rome(old.scheduled_at) || ').',
        'aste.html',
        'auction-rescheduled:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'normal',
        ':' || extract(epoch from old.scheduled_at)::bigint::text
          || '-' || extract(epoch from new.scheduled_at)::bigint::text);
    end if;

    -- Avvio effettivo.
    if old.started_at is null and new.started_at is not null then
      update public.notification_outbox
         set status = 'skipped', error = 'auction_started'
       where status = 'pending'
         and dedupe_key like 'reminder10:' || new.id::text || ':%';
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'participants_active', v_actor);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'live_iniziata',
        'Asta iniziata: ' || new.player_name,
        'L''asta di ' || new.player_name
          || ' è iniziata. Entra subito nella sala aste.',
        'aste.html',
        'auction-started:' || new.id::text,
        'auction-' || new.id::text,
        1800, 'high');
    end if;

    -- Conclusa, in attesa di validazione: partecipanti + SUPER ADMIN.
    if old.status in ('live', 'paused')
       and new.status = 'awaiting_validation' then
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'participants_all', v_actor);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'live_conclusa',
        'Asta conclusa: ' || new.player_name,
        case
          when new.leader_team_name is not null then
            new.leader_team_name || ' è in testa a '
            || coalesce(new.current_bid, 0)::text
            || ' crediti. In attesa di validazione del SUPER ADMIN.'
          else
            'Nessuna offerta per ' || new.player_name
            || '. In attesa di validazione del SUPER ADMIN.'
        end,
        'aste.html',
        'auction-awaiting:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'normal');
      perform public.push_enqueue_to_profiles(
        public.push_super_admin_ids(),
        'live_conclusa',
        'Asta da validare: ' || new.player_name,
        case
          when new.leader_team_name is not null then
            new.leader_team_name || ' ha vinto l''asta di '
            || new.player_name || ' a '
            || coalesce(new.current_bid, 0)::text
            || ' crediti: serve la tua validazione.'
          else
            'L''asta di ' || new.player_name
            || ' è finita senza offerte: serve la tua validazione.'
        end,
        'aste.html',
        'auction-awaiting-super:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'high');
    end if;

    -- Validata.
    if old.status = 'awaiting_validation' and new.status = 'validated' then
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'participants_all', null);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'live_validazione',
        'Asta validata: ' || new.player_name,
        case
          when new.outcome = 'sold' then
            new.winner_team_name || ' acquista ' || new.player_name
            || ' per ' || coalesce(new.final_price, 0)::text
            || ' crediti. Risultato ufficiale.'
          else
            'L''asta di ' || new.player_name
            || ' è stata validata senza assegnazione.'
        end,
        'acquisti.html',
        'auction-validated:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'normal');
    end if;

    -- Non validata (auction_admin_reject: cancelled + outcome rejected).
    if old.status = 'awaiting_validation'
       and new.status = 'cancelled'
       and new.outcome = 'rejected' then
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'participants_all', null);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'live_validazione',
        'Asta non validata: ' || new.player_name,
        'Il SUPER ADMIN non ha validato l''asta di ' || new.player_name
          || ': nessun acquisto registrato.',
        'aste.html',
        'auction-rejected:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'normal');
    end if;

    -- Annullata prima dell'avvio (manuale o sotto i 2 interessi).
    if old.status in ('scheduled', 'waiting')
       and new.status = 'cancelled'
       and coalesce(new.outcome, 'cancelled') = 'cancelled' then
      update public.notification_outbox
         set status = 'skipped', error = 'auction_cancelled'
       where status = 'pending'
         and dedupe_key like 'reminder10:' || new.id::text || ':%';
      v_recipients := public.push_auction_recipients(
        new.id, new.player_id, 'interested', v_actor);
      perform public.push_enqueue_to_profiles(
        v_recipients,
        'aste_cambio_data',
        'Asta annullata: ' || new.player_name,
        'L''asta di ' || new.player_name || ' prevista il '
          || public.push_fmt_rome(new.scheduled_at)
          || ' è stata annullata.',
        'aste.html',
        'auction-cancelled:' || new.id::text,
        'auction-' || new.id::text,
        86400, 'normal');
    end if;
  exception when others then
    raise warning 'v41 push auction: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_auction_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_auction on public.auctions;
create trigger zz_push_auction
  after insert or update on public.auctions
  for each row execute function public.push_auction_trigger();

-- Nuova offerta -> precedente leader superato (outbid).
-- Al momento dell'insert in auction_bids, auctions.leader_profile_id è
-- ancora il vecchio leader (auction_bid aggiorna l'asta subito dopo).
create or replace function public.push_bid_insert_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_auction public.auctions;
begin
  begin
    select * into v_auction from public.auctions where id = new.auction_id;
    if found
       and v_auction.leader_profile_id is not null
       and v_auction.leader_profile_id <> new.profile_id then
      perform public.enqueue_notification(
        v_auction.leader_profile_id,
        'live_outbid',
        'Superato su ' || v_auction.player_name,
        new.team_name || ' ha offerto ' || new.amount::text
          || ' crediti per ' || v_auction.player_name
          || '. Rilancia entro la scadenza!',
        'aste.html',
        'outbid:' || new.id::text || ':'
          || v_auction.leader_profile_id::text,
        now(),
        'auction-' || new.auction_id::text,
        1800, 'high');
    end if;
  exception when others then
    raise warning 'v41 push bid: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_bid_insert_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_bid_insert on public.auction_bids;
create trigger zz_push_bid_insert
  after insert on public.auction_bids
  for each row execute function public.push_bid_insert_trigger();

-- Acquisto diretto effettuato -> società acquirente + SUPER ADMIN.
-- Revoca SUPER ADMIN -> società interessata.
create or replace function public.push_direct_purchase_trigger()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  begin
    if tg_op = 'INSERT' and new.status = 'active' then
      if new.profile_id is not null then
        perform public.enqueue_notification(
          new.profile_id,
          'acquisti_conferma',
          'Acquisto diretto: ' || new.player_name,
          'Hai acquistato ' || new.player_name || ' per '
            || new.price::text || ' credito.',
          'acquisti.html',
          'direct-purchase:' || new.id::text || ':'
            || new.profile_id::text,
          now(),
          'player-' || coalesce(new.player_id::text, new.id::text),
          86400, 'normal');
      end if;
      perform public.push_enqueue_to_profiles(
        public.push_super_admin_ids(),
        'acquisti_conferma',
        'Acquisto diretto: ' || new.player_name,
        new.team_name || ' ha acquistato direttamente '
          || new.player_name || ' per ' || new.price::text || ' credito.',
        'acquisti.html',
        'direct-purchase-super:' || new.id::text,
        'player-' || coalesce(new.player_id::text, new.id::text),
        86400, 'normal');
    elsif tg_op = 'UPDATE'
          and old.status = 'active' and new.status = 'revoked'
          and new.profile_id is not null then
      perform public.enqueue_notification(
        new.profile_id,
        'acquisti_conferma',
        'Acquisto revocato: ' || new.player_name,
        'Il SUPER ADMIN ha revocato l''acquisto diretto di '
          || new.player_name || '.',
        'acquisti.html',
        'direct-revoked:' || new.id::text || ':'
          || new.profile_id::text || ':'
          || coalesce(extract(epoch from new.revoked_at)::bigint::text, '0'),
        now(),
        'player-' || coalesce(new.player_id::text, new.id::text),
        86400, 'normal');
    end if;
  exception when others then
    raise warning 'v41 push direct purchase: %', sqlerrm;
  end;
  return new;
end;
$$;
revoke all on function public.push_direct_purchase_trigger()
  from public, anon, authenticated;
drop trigger if exists zz_push_direct_purchase
  on public.direct_purchases;
create trigger zz_push_direct_purchase
  after insert or update of status on public.direct_purchases
  for each row execute function public.push_direct_purchase_trigger();

-- ======================================================================
-- CONTROLLI SCHEDULATI (pg_cron ogni 5 minuti: job "push-reminders")
-- * promemoria asta: UNICO, 10 minuti prima di scheduled_at
--   (niente 1 ora, niente 15 minuti). La finestra di ricerca è
--   (ora+3min, ora+16min] così il job ogni 5 minuti accoda in tempo
--   con scheduled_for = scheduled_at - 10 minuti; se un giro salta,
--   il promemoria parte comunque subito finché mancano >3 minuti.
--   Destinatari: partecipanti attivi/interessati eleggibili
--   (posto acquisti libero: occupati < limite).
-- * acquisto diretto diventato disponibile (eligible_at raggiunto);
-- * apertura acquisti (market_purchases_open_at, 01/01/2027) una tantum;
-- * limite acquisti completato (5/5);
-- * pulizia outbox terminale più vecchia di 90 giorni.
-- Ogni sezione è isolata: un errore non blocca le altre né il job.
-- ======================================================================
create or replace function public.push_run_scheduled_checks()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_result jsonb := '{}'::jsonb;
  v_count integer;
  v_auction record;
  v_row record;
  v_recipients uuid[];
  v_open_at timestamptz;
begin
  -- Un solo giro alla volta (cron + eventuale lancio manuale).
  if not pg_try_advisory_xact_lock(
       hashtextextended('fanta-push-scheduled-checks', 0)) then
    return jsonb_build_object('skipped', 'already_running');
  end if;

  -- ------------------------------------------------ promemoria -10 minuti
  begin
    v_count := 0;
    for v_auction in
      select * from public.auctions
       where status in ('scheduled', 'waiting')
         and started_at is null
         and scheduled_at > v_now + interval '3 minutes'
         and scheduled_at <= v_now + interval '16 minutes'
       order by scheduled_at
    loop
      select coalesce(array_agg(profile_id), array[]::uuid[])
        into v_recipients
        from unnest(public.push_auction_recipients(
               v_auction.id, v_auction.player_id, 'interested', null)
             ) as profile_id
       where public.market_occupied_purchase_slots(profile_id)
             < public.market_purchase_limit();
      v_count := v_count + public.push_enqueue_to_profiles(
        v_recipients,
        'promemoria_10min',
        'Tra 10 minuti: asta di ' || v_auction.player_name,
        'L''asta di ' || v_auction.player_name || ' inizia alle '
          || to_char(v_auction.scheduled_at at time zone 'Europe/Rome',
                     'HH24:MI')
          || ' del '
          || to_char(v_auction.scheduled_at at time zone 'Europe/Rome',
                     'DD/MM/YYYY')
          || '. Entra nella sala aste.',
        'aste.html',
        'reminder10:' || v_auction.id::text,
        'auction-' || v_auction.id::text,
        1200, 'high',
        ':' || extract(epoch from v_auction.scheduled_at)::bigint::text,
        v_auction.scheduled_at - interval '10 minutes');
    end loop;
    v_result := v_result || jsonb_build_object('reminder10', v_count);
  exception when others then
    raise warning 'v41 push checks reminder10: %', sqlerrm;
    v_result := v_result || jsonb_build_object('reminder10_error', sqlerrm);
  end;

  -- ------------------------------------------- acquisto diretto disponibile
  begin
    v_count := 0;
    for v_row in
      select s.player_id, s.single_profile_id, p.name as player_name,
             public.market_direct_eligible_at(s) as eligible_at
        from public.player_market_state s
        join public.players p on p.id = s.player_id
        join public.profiles pr on pr.id = s.single_profile_id
       where s.interest_count = 1
         and s.single_profile_id is not null
         and p.market_status = 'available'
         and pr.active = true and pr.role = 'admin'
         and public.market_direct_eligible_at(s) is not null
         and public.market_direct_eligible_at(s) <= v_now
         and public.market_direct_eligible_at(s)
             > v_now - interval '60 days'
         and v_now >= public.market_purchases_open_at()
         and public.market_occupied_purchase_slots(s.single_profile_id)
             < public.market_purchase_limit()
         and not exists (
           select 1 from public.direct_purchases dp
            where dp.player_id = s.player_id and dp.status = 'active')
    loop
      if public.enqueue_notification(
           v_row.single_profile_id,
           'acquisti_diretto_disponibile',
           'Acquisto diretto disponibile: ' || v_row.player_name,
           'Sei l''unico interessato a ' || v_row.player_name
             || ': puoi acquistarlo ora per 1 credito dalla sezione '
             || 'Svincolati.',
           'svincolati.html',
           'direct-available:' || v_row.player_id::text || ':'
             || v_row.single_profile_id::text || ':'
             || extract(epoch from v_row.eligible_at)::bigint::text,
           v_now,
           'player-' || v_row.player_id::text,
           86400, 'normal') is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_result := v_result || jsonb_build_object('direct_available', v_count);
  exception when others then
    raise warning 'v41 push checks direct_available: %', sqlerrm;
    v_result := v_result
      || jsonb_build_object('direct_available_error', sqlerrm);
  end;

  -- ---------------------------------------------- apertura acquisti 01/01
  begin
    v_open_at := public.market_purchases_open_at();
    v_count := 0;
    if v_now >= v_open_at and v_now < v_open_at + interval '14 days' then
      select coalesce(array_agg(id), array[]::uuid[])
        into v_recipients
        from public.profiles where active = true;
      v_count := public.push_enqueue_to_profiles(
        v_recipients,
        'annunci_mercato',
        'Mercato acquisti aperto',
        'Da oggi '
          || to_char(v_open_at at time zone 'Europe/Rome', 'DD/MM/YYYY')
          || ' sono aperti gli acquisti: diretti per gli interessi '
          || 'unici e aste per i giocatori contesi. Controlla Svincolati '
          || 'e Aste sul portale.',
        'dashboard.html',
        'market-open',
        'market-open',
        86400, 'normal',
        ':' || extract(epoch from v_open_at)::bigint::text);
    end if;
    v_result := v_result || jsonb_build_object('market_open', v_count);
  exception when others then
    raise warning 'v41 push checks market_open: %', sqlerrm;
    v_result := v_result || jsonb_build_object('market_open_error', sqlerrm);
  end;

  -- ------------------------------------------------------- limite 5 raggiunto
  begin
    v_count := 0;
    for v_row in
      select pr.id as profile_id,
             public.market_completed_purchases(pr.id) as completed,
             public.market_purchase_limit() as purchase_limit,
             greatest(
               coalesce((select max(dp.purchased_at)
                           from public.direct_purchases dp
                          where dp.profile_id = pr.id
                            and dp.status = 'active'),
                        '-infinity'::timestamptz),
               coalesce((select max(a.validated_at)
                           from public.auctions a
                          where a.winner_profile_id = pr.id
                            and a.status = 'validated'
                            and a.outcome = 'sold'),
                        '-infinity'::timestamptz)
             ) as last_completed_at
        from public.profiles pr
       where pr.active = true and pr.role = 'admin'
         and public.market_purchase_limit() > 0
         and public.market_completed_purchases(pr.id)
             >= public.market_purchase_limit()
    loop
      if public.enqueue_notification(
           v_row.profile_id,
           'acquisti_limite',
           'Limite acquisti raggiunto: '
             || v_row.completed::text || '/'
             || v_row.purchase_limit::text,
           'Hai completato ' || v_row.completed::text || ' acquisti su '
             || v_row.purchase_limit::text
             || ': non puoi più manifestare interessi, partecipare ad '
             || 'aste o acquistare altri giocatori.',
           'acquisti.html',
           'purchase-limit:' || v_row.profile_id::text || ':'
             || v_row.completed::text || '/'
             || v_row.purchase_limit::text || ':'
             || coalesce(
                  extract(epoch from v_row.last_completed_at)
                    ::bigint::text, '0'),
           v_now,
           'purchase-limit',
           86400, 'normal') is not null then
        v_count := v_count + 1;
      end if;
    end loop;
    v_result := v_result || jsonb_build_object('purchase_limit', v_count);
  exception when others then
    raise warning 'v41 push checks purchase_limit: %', sqlerrm;
    v_result := v_result
      || jsonb_build_object('purchase_limit_error', sqlerrm);
  end;

  -- ------------------------------------------------------------- pulizia
  begin
    delete from public.notification_outbox
     where status in ('sent', 'skipped', 'failed')
       and created_at < v_now - interval '90 days';
    get diagnostics v_count = row_count;
    v_result := v_result || jsonb_build_object('cleanup_deleted', v_count);
  exception when others then
    raise warning 'v41 push checks cleanup: %', sqlerrm;
  end;

  return v_result || jsonb_build_object('checked_at', v_now);
end;
$$;
revoke all on function public.push_run_scheduled_checks()
  from public, anon, authenticated;
grant execute on function public.push_run_scheduled_checks()
  to service_role;

-- ======================================================================
-- INVOCAZIONE SENDER (pg_cron ogni minuto: job "push-sender-dispatch")
-- Chiama l'Edge Function push-sender via pg_net con header
-- x-push-secret letto da Vault (secret "push_sender_secret", stesso
-- valore del secret PUSH_SENDER_SECRET dell'Edge Function).
-- L'URL è quello del progetto del portale (config.js): se il progetto
-- Supabase cambia, aggiornare SOLO questa costante.
-- Se non c'è nulla di dovuto, non chiama nemmeno la funzione.
-- Se Vault/pg_net/secret mancano ritorna un messaggio, senza errori:
-- le righe restano pending (vedi v41-ISTRUZIONI.md per le alternative).
-- ======================================================================
create or replace function public.push_invoke_sender()
returns text
language plpgsql security definer set search_path = public
as $$
declare
  v_secret text;
  v_request_id bigint;
  v_due integer;
begin
  select count(*) into v_due
    from public.notification_outbox
   where (status = 'pending'
          and coalesce(next_attempt_at, scheduled_for) <= now())
      or (status = 'sending'
          and claimed_at < now() - interval '5 minutes');
  if v_due = 0 then
    return 'nessuna notifica dovuta';
  end if;

  begin
    select decrypted_secret into v_secret
      from vault.decrypted_secrets
     where name = 'push_sender_secret'
     limit 1;
  exception when others then
    return 'Vault non disponibile: ' || sqlerrm;
  end;
  if v_secret is null or btrim(v_secret) = '' then
    return 'secret Vault "push_sender_secret" mancante: '
      || v_due::text || ' notifiche in attesa';
  end if;

  begin
    select net.http_post(
      url := 'https://epjtumsfjqtubhunoani.supabase.co/functions/v1/push-sender',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-push-secret', v_secret),
      body := jsonb_build_object('action', 'dispatch', 'limit', 50),
      timeout_milliseconds := 15000
    ) into v_request_id;
  exception when others then
    return 'pg_net non disponibile: ' || sqlerrm;
  end;
  return 'sender invocato, request_id=' || coalesce(v_request_id::text, '?')
    || ', dovute=' || v_due::text;
end;
$$;
revoke all on function public.push_invoke_sender()
  from public, anon, authenticated;
grant execute on function public.push_invoke_sender() to service_role;

-- ------------------------------------------------------------ job pg_cron
-- Idempotente (stesso pattern di mercato-aste-2027.sql). Se pg_cron non
-- è disponibile la migrazione non fallisce: i job vanno creati a mano
-- dopo l'abilitazione dell'estensione (v41-ISTRUZIONI.md).
do $$
begin
  begin
    if exists (select 1 from cron.job where jobname = 'push-reminders') then
      perform cron.unschedule('push-reminders');
    end if;
    perform cron.schedule(
      'push-reminders',
      '*/5 * * * *',
      'select public.push_run_scheduled_checks();'
    );
    if exists (select 1 from cron.job
                where jobname = 'push-sender-dispatch') then
      perform cron.unschedule('push-sender-dispatch');
    end if;
    perform cron.schedule(
      'push-sender-dispatch',
      '* * * * *',
      'select public.push_invoke_sender();'
    );
  exception when others then
    raise warning 'v41: job pg_cron non creati (%). Vedi v41-ISTRUZIONI.md.', sqlerrm;
  end;
end;
$$;

-- ======================================================================
-- VERIFICHE MANUALI (commentate, da eseguire a mano se serve)
--   select jobname, schedule, active from cron.job
--    where jobname like 'push-%';
--   select public.push_run_scheduled_checks();
--   select public.push_invoke_sender();
--   select status, count(*) from public.notification_outbox
--    group by status order by status;
--   select created_at, category, title, status, attempts, error
--     from public.notification_outbox order by created_at desc limit 20;
--   select profile_id, count(*) from public.push_subscriptions
--    where enabled group by profile_id;
-- ======================================================================
