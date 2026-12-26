# Contributing to ScreenForge

Thank you for contributing to **ScreenForge**, an open-source cross-platform Screen Studio.

## Local Development

Requirements:
- Node.js `>= 20` (recommended: Node 22 or 24)
- Optional: `ffmpeg` on `PATH` for local 1080p / 4K MP4 and 2-pass palette GIF mastering

```bash
git clone https://github.com/xixihhhh/screenforge.git
cd screenforge
npm ci
npm run typecheck
npm run build
npm test
```

Launch the local studio server (SQLite + FFmpeg SSE queue):

```bash
npm run studio
```

Launch the Vite hot-reload frontend against the local studio server:

```bash
npm run dev:web
```

## Architecture Boundaries

- `src/browser-engine.ts` and everything it re-exports (`src/types/`, `src/engine/`, `src/export/`, `src/render/ffmpeg-plan.ts`) **must stay 100% browser-safe** (zero `node:*`, zero `sql.js`, zero `child_process` imports).
- `src/storage/`, `src/render/ffmpeg-renderer.ts`, `src/server/`, `src/cli/`, and `src/mcp/` run on Node.js.
- `web/` compiles into `docs/` via `npm run build:web` (Vite + `scripts/postbuild-pwa.mjs`), keeping the offline GitHub Pages Studio and `docs/sw.js` precache list in sync.

## Pull Request Checklist

1. Run `npm run typecheck && npm run build && npm test && npm audit --audit-level=high`.
2. Add or update unit tests in `tests/core/` or `tests/web/`.
3. Keep all user-facing strings localized in both `en` and `zh` inside `web/src/i18n.ts`.
4. Never introduce telemetry, external font CDNs, or cloud uploads — ScreenForge stays `0 B` external transfer.
