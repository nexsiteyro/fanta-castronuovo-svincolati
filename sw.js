"use strict";
/* PORTALE INTERATTIVO FANTA CASTRONUOVO - Service worker v41 (PWA + push).
   Regole di cache:
   - solo shell statica essenziale, versionata (v41);
   - pagine HTML: network-first, copia in cache solo come fallback offline;
   - asset statici versionati (?v=41): cache-first;
   - config.js: network-first (la chiave VAPID può cambiare senza bump);
   - MAI in cache: richieste non-GET, origini esterne (Supabase API/Auth/
     Realtime/Edge Functions, CDN) e dati privati. Le richieste cross-origin
     non vengono nemmeno intercettate. */

const CACHE_NAME = "fanta-portale-v41";
const SHELL = [
  "./",
  "index.html",
  "dashboard.html",
  "svincolati.html",
  "classifica.html",
  "aste.html",
  "acquisti.html",
  "comparatore.html",
  "analisi-squadra.html",
  "notifiche.html",
  "admin.html",
  "style.css?v=41",
  "script.js?v=41",
  "config.js?v=41",
  "supabase.js?v=4",
  "trade-model.js?v=7",
  "manifest.webmanifest",
  "assets/portale-interattivo-icon.jpg",
  "assets/portale-interattivo-icon.jpg",
  "assets/portale-interattivo-icon.jpg",
  "assets/portale-interattivo-icon.jpg",
  "assets/portale-interattivo-icon.svg?v=41",
  "assets/portale-interattivo.svg?v=41"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      /* Attivazione immediata ma controllata: la nuova shell è già
         precaricata per intero, quindi nessuna pagina resta a metà. */
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

function isPageRequest(request, url) {
  return request.mode === "navigate" ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith(".html");
}

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (fallbackUrl) {
      const fallback = await cache.match(fallbackUrl, { ignoreSearch: true });
      if (fallback) return fallback;
    }
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  /* Origini esterne (Supabase, CDN): mai intercettate, mai in cache. */
  if (url.origin !== self.location.origin) return;
  /* Difesa in profondità: nessun endpoint dati/auth/funzioni in cache. */
  if (/\/(rest|auth|realtime|functions|storage)\//.test(url.pathname)) return;
  if (url.pathname.endsWith("/sw.js")) return;
  if (isPageRequest(request, url)) {
    event.respondWith(networkFirst(request, "dashboard.html"));
    return;
  }
  if (url.pathname.endsWith("/config.js")) {
    event.respondWith(networkFirst(request, "config.js?v=41"));
    return;
  }
  event.respondWith(cacheFirst(request));
});

/* ---------- Notifiche push ---------- */
self.addEventListener("push", (event) => {
  let payload = {};
  if (event.data) {
    try { payload = event.data.json() || {}; }
    catch (_) { payload = { body: event.data.text() }; }
  }
  const title = payload.title || "FANTA CASTRONUOVO";
  const options = {
    body: payload.body || "Novità dal Portale Interattivo.",
    icon: payload.icon || "assets/portale-interattivo-icon.jpg",
    badge: payload.badge || "assets/portale-interattivo-icon.jpg",
    tag: payload.tag || "fanta-portale",
    renotify: Boolean(payload.tag),
    data: { url: (payload.data && payload.data.url) || payload.url || "dashboard.html?v=41" }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(
    (event.notification.data && event.notification.data.url) || "dashboard.html?v=41",
    self.registration.scope
  ).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (new URL(client.url).pathname === new URL(target).pathname && "focus" in client) {
          return client.focus();
        }
      }
      const anyClient = clients.find((client) => "navigate" in client && "focus" in client);
      if (anyClient) return anyClient.navigate(target).then((client) => client && client.focus());
      return self.clients.openWindow(target);
    })
  );
});

/* Se il browser ruota l'endpoint, ri-sottoscrivi con le stesse opzioni e
   avvisa le pagine aperte: script.js risincronizza l'iscrizione col backend
   (serve la sessione della società, che il service worker non ha). */
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription && event.oldSubscription.options;
  if (!options) return;
  event.waitUntil(
    self.registration.pushManager.subscribe(options)
      .then(() => self.clients.matchAll({ type: "window", includeUncontrolled: true }))
      .then((clients) => clients.forEach((client) =>
        client.postMessage({ type: "push-subscription-changed" })))
      .catch(() => {})
  );
});
