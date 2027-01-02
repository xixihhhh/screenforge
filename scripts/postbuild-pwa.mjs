import ts from "typescript";
import { build } from "vite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const rootDir = resolve(here, "..");
const docsDir = join(rootDir, "docs");
const assetsDir = join(docsDir, "assets");
const apiDir = join(docsDir, "api");

const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));
const version = pkg.version || "0.6.0";
const homepage = "https://xixihhhh.github.io/screenforge/";

mkdirSync(assetsDir, { recursive: true });
mkdirSync(apiDir, { recursive: true });

// Ship a self-contained page. The same HTML entry works in Vite dev mode,
// and the built copy also works when opened directly from disk.
const demo = "redaction-playground";
const web = join(rootDir, "web");
const bundle = await build({
  configFile: false, logLevel: "error",
  build: {
    target: "es2022", write: false,
    lib: { entry: join(web, "src", demo + ".ts"), name: "screenforgeDemo", formats: ["iife"] },
  },
});
const [chunk] = bundle[0].output;
if (bundle[0].output.length !== 1 || chunk.type !== "chunk") throw new Error("Unexpected demo assets.");
const demoHtml = readFileSync(join(web, demo + ".html"), "utf8")
  .replaceAll("\r\n", "\n")
  .replace("<head>", `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; worker-src 'self'; form-action 'none'; base-uri 'none'" />`)
  .replace(`<link rel="stylesheet" href="./src/styles/${demo}.css" />`,
    () => `<style>\n${readFileSync(join(web, "src/styles", demo + ".css"), "utf8").replaceAll("\r\n", "\n")}</style>`)
  .replace(`    <script type="module" src="./src/${demo}.ts"></script>\n`, "")
  // Defer the inline module until parsing finishes. Paint the localized
  // controls and measured values together even when HTML arrives in chunks.
  .replace("</head>", () => `  <script type="module" blocking="render">
${chunk.code}
  </script>
  </head>`);
if (demoHtml.includes('"./src/')) throw new Error("Unbundled demo reference.");
writeFileSync(join(docsDir, demo + ".html"), demoHtml);

// Keep the embeddable, dependency-free ES module ready to self-host.
const recorder = ts.transpileModule(readFileSync(join(rootDir, "src/telemetry/page-recorder.ts"), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText;
writeFileSync(join(docsDir, "page-recorder.js"), recorder);

// 1. Parse built docs/index.html to discover 100% of built Vite entry assets
const indexPath = join(docsDir, "index.html");
if (!existsSync(indexPath)) {
  throw new Error(`Expected built entry at ${indexPath}. Run Vite build first.`);
}
const indexHtml = readFileSync(indexPath, "utf8");

const assetMatches = new Set();
const hrefSrcRegex = /(?:src|href)=["'](\.\/assets\/[^"']+)["']/g;
let match;
while ((match = hrefSrcRegex.exec(indexHtml)) !== null) {
  assetMatches.add(match[1]);
}

// Import and WebCodecs export load on demand. Cache their hashed chunks
// too so a fresh offline page can import and export without touching the network.
const manifestPath = join(docsDir, ".vite/screenforge-manifest.json");
if (existsSync(manifestPath)) {
  const entries = Object.values(JSON.parse(readFileSync(manifestPath, "utf8")));
  for (const { file, css = [] } of entries) {
    for (const path of [file, ...css]) {
      if (path.startsWith("assets/")) assetMatches.add("./" + path);
    }
  }
  rmSync(manifestPath);
}

// 2. Prune stale Vite hashed bundles while preserving static media (demo.gif, social-preview.png, icons)
const activeAssetNames = new Set(
  [...assetMatches].map((rel) => rel.replace(/^\.\/assets\//, "")),
);
for (const file of readdirSync(assetsDir)) {
  if (/^(?:index|browser-media)-[A-Za-z0-9_-]+\.(js|css)$/.test(file) && !activeAssetNames.has(file)) {
    rmSync(join(assetsDir, file), { force: true });
  }
}

// 3. Write static browser-offline health endpoint (zero 404 console error on GitHub Pages / static serve;
//    overridden live by `screenforge studio` HTTP server route `/api/health`!)
writeFileSync(
  join(apiDir, "health"),
  `${JSON.stringify(
    {
      ok: true,
      name: "screenforge",
      version,
      mode: "browser-offline",
      ffmpegAvailable: false,
    },
    null,
    2,
  )}\n`,
  "utf8",
);

// 4. Write precision matte charcoal + vermilion favicon SVG
const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="14" fill="#0C0E12"/>
  <rect x="3" y="3" width="58" height="58" rx="11" stroke="#252A36" stroke-width="2"/>
  <rect x="11" y="13" width="42" height="27" rx="5" fill="#151820" stroke="#3B82F6" stroke-width="2"/>
  <circle cx="17" cy="18" r="1.8" fill="#FF4D2E"/>
  <circle cx="23" cy="18" r="1.8" fill="#F59E0B"/>
  <circle cx="29" cy="18" r="1.8" fill="#10B981"/>
  <path d="M26 23L35 28.5L26 34V23Z" fill="#F3F5F8"/>
  <rect x="11" y="45" width="42" height="6" rx="3" fill="#1B1F2A"/>
  <rect x="19" y="45" width="16" height="6" rx="3" fill="#3B82F6"/>
  <rect x="29" y="42" width="2.5" height="12" rx="1" fill="#FF4D2E"/>
</svg>
`;
writeFileSync(join(docsDir, "favicon.svg"), faviconSvg, "utf8");

// 5. Write PWA manifest with file_handlers for .sforge.json, .mp4, .webm
const manifest = {
  name: "ScreenForge — Open-Source Screen Studio",
  short_name: "ScreenForge",
  description:
    "Open-source cross-platform Screen Studio: 2nd-order spring-physics auto-zoom NLE timeline, auto silence cut, FCPXML v1.10 & 4K FFmpeg mastering.",
  start_url: "./",
  scope: "./",
  display: "standalone",
  orientation: "any",
  theme_color: "#0C0E12",
  background_color: "#0C0E12",
  icons: [
    {
      src: "./assets/icon-192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any maskable",
    },
    {
      src: "./assets/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any maskable",
    },
  ],
  file_handlers: [
    {
      action: "./",
      accept: {
        "application/json": [".sforge.json"],
        "video/mp4": [".mp4"],
        "video/webm": [".webm"],
      },
    },
  ],
};
writeFileSync(join(docsDir, "manifest.webmanifest"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

// 6. Build deterministic precache manifest & strict Service Worker (navigate-only fallback + 503 for non-nav offline misses)
const precacheSet = new Set([
  "./",
  "./index.html",
  "./redaction-playground.html",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./api/health",
  "./page-recorder.js",
  ...assetMatches,
]);

if (existsSync(join(assetsDir, "icon-192.png"))) precacheSet.add("./assets/icon-192.png");
if (existsSync(join(assetsDir, "icon-512.png"))) precacheSet.add("./assets/icon-512.png");

const precacheList = [...precacheSet].sort();
const hash = createHash("sha256")
  .update(version)
  .update(indexHtml)
  .update(demoHtml)
  .update(recorder)
  .update(precacheList.join("|"))
  .digest("hex")
  .slice(0, 8);

const cacheName = `screenforge-pwa-v${version}-sw4-${hash}`;

const swCode = `/* ScreenForge Offline-First Service Worker (${cacheName}) */
const CACHE_NAME = ${JSON.stringify(cacheName)};
const PRECACHE_URLS = ${JSON.stringify(precacheList, null, 2)};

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
`;
writeFileSync(join(docsDir, "sw.js"), swCode, "utf8");

// 7. Write 404.html, robots.txt, sitemap.xml, and llms.txt (ZERO bare npx!)
const html404 = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex" />
    <meta name="theme-color" content="#0C0E12" />
    <title>ScreenForge — Redirecting to Studio</title>
    <style>
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        background: #0c0e12;
        color: #f3f5f8;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
      }
      .box {
        text-align: center;
        padding: 28px 32px;
        background: #151820;
        border: 1px solid #252a36;
        border-radius: 12px;
      }
      a {
        display: inline-block;
        margin-top: 14px;
        padding: 8px 16px;
        border-radius: 6px;
        background: #ff4d2e;
        color: #fff;
        text-decoration: none;
        font-weight: 600;
      }
    </style>
  </head>
  <body>
    <div class="box">
      <h1>ScreenForge Studio</h1>
      <p>That route does not exist. Open the Cinema NLE Studio below.</p>
      <a href="./">Launch ScreenForge</a>
    </div>
  </body>
</html>
`;
writeFileSync(join(docsDir, "404.html"), html404, "utf8");

writeFileSync(
  join(docsDir, "robots.txt"),
  `User-agent: *\nAllow: /\nSitemap: ${homepage}sitemap.xml\n`,
  "utf8",
);

const today = new Date().toISOString().slice(0, 10);
writeFileSync(
  join(docsDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${homepage}</loc>
    <lastmod>${today}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>1.0</priority>
  </url>
  <url>
    <loc>${homepage}redaction-playground.html</loc>
    <lastmod>${today}</lastmod>
    <priority>0.9</priority>
  </url>
</urlset>
`,
  "utf8",
);

const tgzUrl = `https://github.com/xixihhhh/screenforge/releases/download/v${version}/screenforge-${version}.tgz`;
const llmsTxt = `# ScreenForge (v${version})

> Local screen recording, timeline editing and frame-by-frame export for product walkthroughs.

- Browser studio ${homepage}
- Interactive source-mask comparison and zero-text event inspector ${homepage}redaction-playground.html
- Source https://github.com/xixihhhh/screenforge
- Release ${tgzUrl}
- MIT license

## Capture and media

Browser capture uses user permission. Only page-local pointer events and shortcut chords are tracked. Recorder controls, editable fields and ordinary text are excluded. Import a cursor sidecar for other applications. Browser sessions keep media in memory. Preserve original files with the project JSON for relinking.

Local Studio stores projects in .screenforge/projects.sqlite and original media in .screenforge/assets/<sha256>.<ext>. POST raw bytes to /api/projects/:id/media?kind=video, webcam or audio for a saved project. The response includes ID, digest, path and ffprobe stream metadata. Missing or modified bindings block export. Relink the source before retrying. Synthetic input is limited to explicit demo projects or --synthetic.

## Editing and export

- Draw opaque source masks in Stage. redactionMasks uses normalized x, y, width and height before crop, zoom and blur. Times are source milliseconds with conservative boundary coverage. Check compressed edges, captions, keys, audio and webcam separately. Project files and interchange exports can expose the unmasked original.
- The spring solver integrates at 120 Hz and drives a shared per-frame stage with Device Bezels (none, macos-window, browser-chrome with HTTPS lock, phone-frame with earpiece island), 12 studio wallpapers, velocity-driven 3D perspective tilt with specular edge highlight, Smart Click Spotlight vignette (smooth focus highlight circle and soft-edge dimming synced across Canvas preview and FFmpeg), cursor, clicks, shadows, motion blur, webcam PiP, smooth fade-in/out keystroke HUD capsules (bottom-left, bottom-center, bottom-right) and captions.
- Auto Silence Cut intersects the active clips with silence ranges and restores a pre-cut snapshot. Single-clip mute produces silent audio.
- Browser WebCodecs export writes 30 fps VP9 WebM previews up to 1280 pixels on the long edge with Opus when audio is available.
- Local Studio and the CLI use FFmpeg, ffprobe and native Canvas for H.264/AAC MP4 up to 4K 60 fps, VP9 WebM and silent two-pass GIF. Font appearance can vary by host.
- Export FCPXML 1.10, shot-manifest.json 1.0, cutstudio.overlay.v1.json (CutStudio V2 overlay track package), SRT and VTT. Manifest source and source_tool are screenforge. Captions use output-time seconds. Source media must travel separately.
- MCP exposes 10 stdio tools including set_studio_presentation and export_cutstudio_overlay to configure bezels, wallpapers, velocity 3D tilt, click spotlight vignette, keystroke HUD and CutStudio V2 overlays consistently with CLI and Web Studio.

## Commands

    npx -y --package ${tgzUrl} screenforge --version
    npx -y --package ${tgzUrl} screenforge studio --port 4190
    screenforge present edit.sforge.json -o styled.sforge.json --bezel macos-window --tilt-3d on --tilt-strength 0.6 --spotlight on --spotlight-strength 0.6 --keystroke-position bottom-right --keystroke-duration 1500
    screenforge export-cutstudio styled.sforge.json -o overlay.cutstudio.overlay.v1.json
    screenforge render styled.sforge.json --input capture.mp4 -o result.mp4 --res 1080p --fps 30
    screenforge mcp
`;
writeFileSync(join(docsDir, "llms.txt"), llmsTxt, "utf8");

console.log(
  `[postbuild-pwa] Generated ${cacheName} precaching ${precacheList.length} assets: ${precacheList.join(", ")}`,
);
