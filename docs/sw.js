/* ScreenForge Offline-First Service Worker (screenforge-pwa-v0.4.0-ab3ff339) */
const CACHE_NAME = "screenforge-pwa-v0.4.0-ab3ff339";
const PRECACHE_URLS = [
  "./",
  "./api/health",
  "./assets/browser-media-BsW1ynk6.js",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/index-BIjsj7ed.js",
  "./assets/index-DyjBUFg6.css",
  "./favicon.svg",
  "./index.html",
  "./manifest.webmanifest",
  "./page-recorder.js",
  "./redaction-playground.html"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith("screenforge-pwa-") && k !== CACHE_NAME).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  const cachedResponse = (url) => caches.open(CACHE_NAME).then((cache) => cache.match(url));

  // Keep the two documents separate even for language / campaign queries.
  if (request.mode === "navigate" && !url.pathname.includes("/api/")) {
    const scope = self.registration.scope;
    const key = url.pathname === new URL("./redaction-playground.html", scope).pathname
      ? "./redaction-playground.html" : "./index.html";
    const knownPage = url.pathname === new URL(scope).pathname || url.pathname === new URL(key, scope).pathname;
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (knownPage && res.ok && !res.redirected && res.headers.get("Content-Type")?.includes("text/html")) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(key, copy));
          }
          return res;
        })
        .catch(() =>
          cachedResponse(key).then(
            (cached) =>
              cached ||
              new Response("ScreenForge Offline", {
                status: 503,
                headers: { "Content-Type": "text/plain; charset=utf-8" },
              })
          )
        )
    );
    return;
  }

  // API endpoints: always try live local screenforge studio server first;
  // fall back to precached ./api/health only, returning 503 for uncached misses
  if (url.pathname.includes("/api/")) {
    event.respondWith(
      fetch(request).catch(() =>
        cachedResponse(request).then(
          (cached) =>
            cached ||
            new Response("Offline", {
              status: 503,
              statusText: "Service Unavailable",
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            })
        )
      )
    );
    return;
  }

  // Static subresources: cache-first, network fallback, STRICT 503 on offline miss (never return HTML!)
  event.respondWith(
    cachedResponse(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((res) => {
          if (res && res.ok && res.type === "basic") {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return res;
        })
        .catch(
          () =>
            new Response("Offline", {
              status: 503,
              statusText: "Service Unavailable",
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            })
        );
    })
  );
});
