# Changelog

All notable changes to **ScreenForge** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-04-12

### Added
- **2nd-Order Spring-Damper Camera Physics (`src/engine/spring-camera.ts`)**: Fixed `1/120s` semi-implicit Euler ODE integrator with 4 presets (`snappy`, `smooth`, `cinematic`, `mechanical`), strict `[0..1]` viewport clamping (zero black-edge leaks), directional motion blur vectors, and click-ripple state evaluation.
- **Deterministic Auto-Zoom & Keystroke HUD (`src/engine/auto-zoom.ts`)**: Clusters `.cursor-track.json` click/shortcut/dwell hotspots into non-overlapping editable zoom clips and synthesizes grouped shortcut HUD pills (`⌘K`, `⇧⌘P`, `↵`).
- **Pure-TS Audio Silence & Dead-Air Detector (`src/engine/silence-cut.ts`)**: PCM WAV & RMS envelope analyzer with waveform peak generation, non-destructive cut segments, and exact seconds-saved readout.
- **60fps Cinema Mastering Studio Web UI (`web/` -> `docs/`)**:
  - Matte charcoal precision NLE with 5 interactive tracks (Video Segments, Cobalt Zoom & Pan with drag/resize handles, Webcam PiP, Amber Keystroke HUD, Emerald Audio Waveform + Captions).
  - Preloaded 16-second interactive SaaS product demo so visitors hit `Space` and see spring auto-zoom within 2 seconds.
  - Real browser multi-track capture (`getDisplayMedia` + `getUserMedia` + live cursor/click/keystroke telemetry) and local MP4/WebM + `.cursor-track.json` + `.sforge.json` import.
  - Dual-mode architecture: 100% offline PWA with Canvas2D WebM export and Service Worker precaching, automatically unlocking SQLite project persistence and SSE FFmpeg render queue when served by `screenforge studio`.
  - Bilingual `EN / 中文` interface, live `PerformanceObserver` `0 B` privacy audit popover, mobile `<900px` tabbed studio (`0px` overflow), and WeChat/XHS WebView guard banner.
- **Pro NLE & Ecosystem Exporters (`src/export/`)**: Valid FCPXML v1.10 (DaVinci Resolve, Final Cut Pro, CutBridge), `shot-manifest.json` v1.0, and SRT/WebVTT captions.
- **Local FFmpeg Mastering Pipeline & SQLite Server (`src/render/`, `src/storage/`, `src/server/`)**: 1080p MP4, 4K 60fps MP4, VP9 WebM, and 2-pass Bayer palette GIF rendering with real-time Server-Sent Events progress streaming.
- **CLI & 8-Tool Stdio MCP Server (`src/cli/`, `src/mcp/`)**: Symlink-safe CLI (`studio`, `render`, `auto-zoom`, `silence-cut`, `export-fcpxml`, `export-manifest`, `init-demo`, `mcp`) and zero-dependency JSON-RPC 2.0 MCP server.
