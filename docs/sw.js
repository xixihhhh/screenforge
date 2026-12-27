/* ScreenForge Offline-First Service Worker (screenforge-pwa-v0.4.0-815c9206) */
const CACHE_NAME = "screenforge-pwa-v0.4.0-815c9206";
const PRECACHE_URLS = [
  "./",
  "./api/health",
  "./assets/browser-media-CO6sw6p2.js",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/index-DyGNPglP.js",
  "./assets/index-saT7J_UW.css",
  "./favicon.svg",
  "./index.html",
  "./manifest.webmanifest",
  "./page-recorder.js"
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

  // Navigation requests: serve cached app shell seamlessly when offline
  if (request.mode === "navigate" && !url.pathname.includes("/api/")) {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", copy));
          }
          return res;
        })
        .catch(() =>
          cachedResponse("./index.html").then(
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
