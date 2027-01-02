/* ScreenForge Offline-First Service Worker (screenforge-pwa-v0.5.1-sw4-599b0564) */
const CACHE_NAME = "screenforge-pwa-v0.5.1-sw4-599b0564";
const PRECACHE_URLS = [
  "./",
  "./api/health",
  "./assets/browser-media-DgiJ7Eh0.js",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/index-BxaSVd8m.js",
  "./assets/index-C6jlL68v.css",
  "./favicon.svg",
  "./index.html",
  "./manifest.webmanifest",
  "./page-recorder.js",
  "./redaction-playground.html"
];

// Bypass stale HTTP entries without replacing them if installation fails.
async function precache() {
  const entries = await Promise.all(PRECACHE_URLS.map(async (path) => {
    const url = new URL(path, self.registration.scope);
    const response = await fetch(new Request(url, { cache: "no-store" }));
    const isPage = path === "./" || path.endsWith(".html");
    if (response.status !== 200 || response.redirected ||
        (isPage && !response.headers.get("Content-Type")?.includes("text/html"))) {
      throw new Error("Cannot precache " + path);
    }
    return [path, response];
  }));
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(entries.map(([path, response]) => cache.put(path, response)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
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
      fetch(request, { cache: "reload" })
        .then(async (res) => {
          if (knownPage && res.status === 200 && !res.redirected && res.headers.get("Content-Type")?.includes("text/html")) {
            await caches.open(CACHE_NAME).then((cache) => cache.put(key, res.clone())).catch(() => {});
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
      return fetch(request, { cache: "reload" })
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
