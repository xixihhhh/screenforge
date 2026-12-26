<div align="center">

# ScreenForge

**Open-Source Cross-Platform Screen Studio**

Multi-track product demo recorder, 2nd-order spring-physics auto-zoom NLE timeline, 1-click auto silence cut, FCPXML v1.10 exporter & 4K 60fps FFmpeg renderer — **100% local-first, 0 B uploaded**.

[![Live Studio](https://img.shields.io/badge/Live%20Offline%20Studio-GitHub%20Pages-FF4D2E?style=flat-square)](https://xixihhhh.github.io/screenforge/)
[![Release v0.1.0](https://img.shields.io/badge/release-v0.1.0-3B82F6?style=flat-square)](https://github.com/xixihhhh/screenforge/releases/tag/v0.1.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981?style=flat-square)](LICENSE)
[![Zero Uploads](https://img.shields.io/badge/privacy-0%20B%20External-10B981?style=flat-square)](https://xixihhhh.github.io/screenforge/)

[Launch Offline Studio](https://xixihhhh.github.io/screenforge/) · [简体中文](README.zh-CN.md) · [Agent Skill](skills/screenforge/SKILL.md) · [Changelog](CHANGELOG.md)

<br />

![ScreenForge Interactive 5-Track NLE Studio & Spring Auto-Zoom Demo](docs/assets/demo.gif)

</div>

---

## Why ScreenForge?

Screen Studio made polished product demos effortless, but it is macOS-only, closed-source, and costs `$229/year`. **ScreenForge** brings a cinema-grade mastering pipeline to **macOS, Windows, Linux, and Offline Web** under MIT:

| Capability | **ScreenForge (v0.1.0)** | Screen Studio | OBS / Kap |
| --- | :---: | :---: | :---: |
| **Cross-Platform** (macOS / Windows / Linux / Browser PWA) | **Yes** | macOS only | Partial |
| **2nd-Order Spring-Damper Auto-Zoom** (120Hz ODE, zero edge leaks) | **Yes (4 presets)** | Yes | No |
| **True 5-Track Interactive NLE Timeline** (drag/resize zoom & cuts) | **Yes** | Limited | No |
| **1-Click Auto Silence Cut** (PCM RMS + exact seconds saved) | **Yes** | No | Manual |
| **Webcam PiP Auto-Shrink on Zoom** (`circle` / `squircle` / `rounded`) | **Yes** | Yes | Manual |
| **Grouped Keystroke HUD Pills** (`⌘K`, `⇧⌘P`, `↵`) | **Yes** | Yes | Plugin |
| **FCPXML v1.10 Export** (DaVinci Resolve / Final Cut / CutBridge) | **Yes** | No | No |
| **`shot-manifest.json` v1.0 & SRT / WebVTT Captions** | **Yes** | Partial | No |
| **4K 60fps MP4 + 2-Pass Palette GIF (FFmpeg) & Offline WebM** | **Yes** | MP4 / GIF | Raw MKV/MP4 |
| **CLI + 8-Tool Stdio MCP Server** (AI Agent automation) | **Yes** | No | No |
| **Pricing & Privacy** | **Free · MIT · 0 B Cloud** | $229 / yr | Free |

---

## Instant 2-Second Demo (Zero Install)

Open **[https://xixihhhh.github.io/screenforge/](https://xixihhhh.github.io/screenforge/)** and press **`Space`**:
- A preloaded **16-second interactive SaaS walkthrough** runs the exact 120Hz 2nd-order spring camera solver directly in your browser.
- Scrub the vermilion playhead, drag or resize Cobalt zoom keyframes on **Track 2**, switch between 8 curated editorial studio wallpapers, click **Auto Silence Cut** to collapse dead-air pauses, and export **WebM**, **FCPXML v1.10**, **`shot-manifest.json`**, **SRT/VTT**, or **`.sforge.json`** 100% offline.
- Check the live **`0 B` Privacy Audit** badge in the top bar (powered by `PerformanceObserver`) to verify zero external bytes ever leave your machine.

---

## Install Local CLI & 4K FFmpeg Studio

Connect the browser UI to your local machine to unlock **persistent SQLite project libraries** (`.screenforge/projects.sqlite`) and **real 4K 60fps H.264 MP4 / 2-Pass Palette GIF FFmpeg rendering with live SSE progress**:

### Homebrew (macOS & Linux)

```bash
brew install xixihhhh/tap/screenforge
screenforge studio --port 4190
```

### Direct Pinned Release Tarball (Node.js >= 20, Zero Global Install)

```bash
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz screenforge --help
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz screenforge studio --port 4190
```

---

## CLI Workflow

```bash
# Launch the full Local Studio UI + REST/SSE API on http://127.0.0.1:4190
screenforge studio --port 4190

# Create a ready-to-edit 16s demo .sforge.json project
screenforge init-demo launch.sforge.json --silence-cut

# Generate non-overlapping Zoom & Keystroke clips from raw .cursor-track.json
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# Detect dead-air pauses in a narration WAV file and compute time saved
screenforge silence-cut voiceover.wav -o cuts.json --threshold -34 --min-silence 450

# Render 4K 60fps MP4 or 2-Pass Bayer Palette GIF locally via FFmpeg
screenforge render launch.sforge.json -o launch-4k.mp4 --res 4k --fps 60
screenforge render launch.sforge.json -o launch-preview.gif --res gif --fps 15 --synthetic

# Export DaVinci Resolve / Final Cut Pro / CutBridge timelines
screenforge export-fcpxml launch.sforge.json -o launch.fcpxml --fps 60
screenforge export-manifest launch.sforge.json -o launch.shot-manifest.json
```

---

## 8-Tool Stdio MCP Server (Claude / Cursor / Codex)

Run `screenforge mcp` to let coding and creative agents generate demo timelines, tune spring physics, cut silence, export FCPXML, and trigger local 4K FFmpeg renders.

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "npx",
      "args": [
        "-y",
        "--package",
        "https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz",
        "screenforge",
        "mcp"
      ]
    }
  }
}
```

| MCP Tool | Purpose |
| --- | --- |
| `create_demo_project` | Generates the 16s interactive SaaS `.sforge.json` project |
| `generate_auto_zoom` | Clusters `.cursor-track.json` hotspots into editable Zoom & Keystroke tracks |
| `evaluate_camera_path` | Integrates the 120Hz 2nd-order spring ODE camera & motion blur vectors |
| `detect_silence_cuts` | Runs PCM RMS envelope dead-air detection and returns non-destructive cuts |
| `compile_ffmpeg_plan` | Compiles multi-pass FFmpeg filtergraphs (`1080p`, `4k`, `webm`, `gif`) |
| `render_project` | Executes local FFmpeg encoding to MP4, WebM, or 2-pass palette GIF |
| `export_fcpxml` | Exports valid FCPXML v1.10 with rational frame timing & keyframes |
| `export_shot_manifest` | Exports unified `shot-manifest.json` v1.0 for CutBridge / ClipForge / HotClip |

---

## Architecture

```
screenforge/
├── src/
│   ├── types/project.ts          # 5-track .sforge.json v1.0 schema & validators (browser-safe)
│   ├── engine/
│   │   ├── spring-camera.ts      # 120Hz 2nd-order spring-damper ODE + [0..1] viewport clamp
│   │   ├── auto-zoom.ts          # Hotspot clustering + Keystroke HUD synthesizer
│   │   ├── silence-cut.ts        # Pure-TS WAV decoder, RMS silence detector & peak waveforms
│   │   ├── timeline.ts           # Non-destructive split, trim, ripple & speed mapping
│   │   └── demo-project.ts       # 16s interactive SaaS walkthrough generator
│   ├── export/                   # FCPXML v1.10, shot-manifest.json v1.0, SRT & WebVTT
│   ├── render/                   # FFmpeg filtergraph compiler + real local 4K / GIF runner
│   ├── storage/project-store.ts  # WASM SQLite (sql.js) persistent multi-project & render store
│   ├── server/index.ts           # Zero-dependency Node HTTP + SSE Studio server
│   ├── cli/index.ts              # Symlink-safe CLI binary (`screenforge`)
│   ├── mcp/server.ts             # Zero-dependency 8-tool JSON-RPC 2.0 stdio MCP server
│   └── browser-engine.ts         # 100% browser-safe entry (zero Node imports)
├── web/                          # React 18 + Vite 60fps Cinema Stage & 5-Track NLE Studio
├── docs/                         # Built Offline-First PWA (GitHub Pages + SW precache)
└── tests/{core,web}/             # 62 Vitest tests (physics, FFmpeg, SQLite, SSE, MCP, NLE UI)
```

### Keyboard Shortcuts
- `Space` — Play / Pause
- `J` / `K` / `L` — Reverse / Stop / Fast-Forward shuttle
- `S` — Split video clip at playhead
- `Z` — Insert Zoom keyframe at playhead
- `⌘Z` / `⇧⌘Z` — Undo / Redo (60-step stack)
- `←` / `→` — Nudge playhead (`±100ms`, hold `Shift` for `±1s`)

---

## Ecosystem & License

Part of the **[xixihhhh Local-First Open-Source Suite](https://xixihhhh.github.io/)** alongside `CutBridge`, `NodeReel`, `MCPTape`, `MuxGate`, and `UIProof`.

Licensed under the [MIT License](LICENSE).
