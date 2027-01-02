# Changelog

All notable changes to **ScreenForge** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2027-01-02

### Added
- **Smart Click Spotlight Vignette**: Critically damped highlight circle + soft-edge dimming vignette (`spotlightEnabled`, `spotlightStrength` `0..1`, `spotlightRadius` `0.08..0.55`) that smoothly expands during click-focus zooms and retracts smoothly on zoom-out, synchronized across Canvas preview, browser WebM, and local FFmpeg frame composition (`src/types/project.ts`, `src/engine/auto-zoom.ts`, `src/engine/spring-camera.ts`, `src/render/stage-renderer.ts`, `src/render/frame-compositor.ts`, `src/browser-engine.ts`).
- **CutStudio V2 Overlay Track Package (`cutstudio.overlay.v1`)**: Added `src/export/cutstudio-overlay.ts`, CLI `screenforge export-cutstudio`, HTTP endpoint `GET /api/projects/:id/export/cutstudio-overlay`, Web Studio Export Drawer download, and the 10th MCP tool `export_cutstudio_overlay` (with full MCP 2026 boolean annotations) exporting Device Bezel, 3D tilt, Spotlight config, click-focus timestamps, and Keystroke HUD metadata directly mountable on CutStudio V2 tracks.
- **Web Studio Spotlight Controls & PWA Refresh**: Added Spotlight toggle, dimming strength slider, and highlight radius slider in the Stage Inspector, live Spotlight HUD readout chip, and refreshed Service Worker cache key (`screenforge-pwa-v0.6.0-sw4-*`) with `cache: "reload"`.

## [0.5.1] - 2027-01-02

### Added
- **Full MCP 2026 Tool Annotations (9/9 tools)**: Added `annotations` (`title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) across all 9 ScreenForge MCP tools and enforced explicit boolean-hint assertions in `tests/core/cli-and-mcp.test.ts`.
- **Official Plugin Manifest & 512×512 Brand Icon**: Added `.claude-plugin/plugin.json` and `.claude-plugin/icon.png` (512×512 PNG), passing `claude plugin validate --strict .` with 0 `ICON_MISSING`.
- Refreshed offline PWA Service Worker cache key (`screenforge-pwa-v0.5.1-sw4-*`).

## [0.5.0] - 2026-12-30

### Added
- **Device Bezels & Curated Studio Wallpapers**: Added canonical `none`, `macos-window` (red/yellow/green window controls & titlebar), `browser-chrome` (address bar + vector HTTPS security lock icon & custom URL), and `phone-frame` (rounded chassis with top earpiece/camera island & home indicator) while keeping legacy aliases (`macos`, `browser`, `phone`, `minimal`) backward-compatible. Expanded studio wallpapers to 12 presets (`nordic-mist`, `emerald-dusk`, `sunset-clay`, `solid-graphite`, plus existing editorial gradients, grid, pure white, and custom image upload).
- **Velocity-Driven 3D Perspective Tilt**: Added a deterministic, critically damped 3D perspective pitch/yaw tilt driven by the 120 Hz spring camera velocity (`projectTilt3DPoint`, `buildTilt3DMatrix`, `computeVelocityTilt3D`), rendered via seam-free subdivided perspective mesh + directional specular edge highlight in both Canvas preview and FFmpeg export. Configurable toggle and strength (`0..1`) with zero jitter.
- **Smooth Keystroke HUD Overlay**: Added cubic smoothstep fade-in/fade-out envelopes (`evaluateKeystrokeEnvelope`), sculpted high-contrast keycaps, configurable `bottom-left` / `bottom-center` / `bottom-right` placement and display duration (`450..4000 ms`), and whitelisted timestamped shortcut import (`⌘K`, `⇧⌘P`, `Enter`, etc.) in `telemetry/import.ts`.
- **CLI & 9-Tool MCP Parity**: Added `screenforge present` plus `--bezel`, `--wallpaper`, `--tilt-3d`, `--tilt-strength`, `--keystroke-hud`, `--keystroke-position`, and `--keystroke-duration` across CLI commands, and exposed the 9th MCP tool `set_studio_presentation` (plus presentation overrides on `compile_ffmpeg_plan` and `render_project`).
- **PWA Cache Upgrade**: Bumped Service Worker cache version to `screenforge-pwa-v0.5.0-sw4-*` while retaining `cache: "reload"` and strict self-referential canonical URLs.

## [0.4.0] - 2026-12-27

- Probe VideoToolbox, NVENC and VAAPI by encoding frames and retry a failed MP4 job with libx264. Receipts include the actual encoder and mastering mode.
- Master the edited audio at −16 LUFS with optional noise reduction and a gentle gate.
- Share browser, macOS and phone geometry across Studio and local output. Move, time, expand and preview source masks.
- Record authorized, page-local interactions with a standalone ES module and import the sidecar as click-anchored zooms and shortcuts.

## [0.3.0] - 2026-12-27

- Exclude recorder controls and ordinary typing from cursor telemetry, auto-zoom and keyboard badges. Ignore composition, repeats and shortcuts typed into editable fields.
- Draw opaque rectangles on the source layer before camera crops and motion trails. Use the same masked frame for every sample in preview, browser WebM and local exports. Protect timed regions across non-frame-aligned cuts, speed changes and frame-rate conversion.
- Edit source bounds and source-time intervals in Studio. Invalid masks fail closed. Check separate audio, webcam, captions and source-linked files before sharing.
- Add MCP metadata, local marketplace catalogs and contribution templates. Pin CI and release actions.

## [0.2.0] - 2026-12-27

### Added

- Local Studio registers screen, webcam and audio bytes with SHA-256 and ffprobe metadata. The workspace supports byte-range playback, reopening and relinking.
- Browser WebM export seeks a separate decoder per source frame and writes timestamped VP9 video with edited Opus audio. Screen and microphone audio can be mixed during recording.
- The shared stage composites every output frame from the 120 Hz spring solver, including cursor and clicks, framing, shadows, motion blur, webcam, key labels and captions. Local MP4, WebM and two-pass GIF export use FFmpeg pipes.
- Shot manifests now include both `source` and `source_tool` set to `screenforge`, output-time captions and ScreenForge metadata.

### Fixed

- Missing and changed media block export, including a replacement with the exact same byte length. Local rendering verifies the registered digest. Synthetic input requires an explicit demo or CLI flag.
- A single muted clip now exports silence. Silence removal intersects the original edit and saves a reversible snapshot.
- The service worker removes only older ScreenForge caches and limits offline navigation to its own scope. The published page includes its canonical URL.

### Verification

- Fixtures cover decoded frame colors, silent PCM, output frame hashes, short zooms in long captures, durable asset bindings and real Chrome offline export.
- Screen recording uses browser capture APIs. Native desktop capture and global keyboard or pointer hooks remain outside this release.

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
