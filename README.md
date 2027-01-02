<div align="center">

# ScreenForge

**Open-source screen recording, editing and local video export**

Record a walkthrough in your browser, edit zooms, webcam, shortcuts and captions, and export on your own machine.

**[Try it in 15 seconds — compare redaction frames and inspect zero-text telemetry](https://xixihhhh.github.io/screenforge/redaction-playground.html)** · No install

[![Live Studio](https://img.shields.io/badge/Live%20Offline%20Studio-GitHub%20Pages-FF4D2E?style=flat-square)](https://xixihhhh.github.io/screenforge/)
[![Release v0.6.0](https://img.shields.io/badge/release-v0.6.0-3B82F6?style=flat-square)](https://github.com/xixihhhh/screenforge/releases/tag/v0.6.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981?style=flat-square)](LICENSE)

[Launch Offline Studio](https://xixihhhh.github.io/screenforge/) · [简体中文](README.zh-CN.md) · [Agent Skill](skills/screenforge/SKILL.md) · [Changelog](CHANGELOG.md)

<br />

![ScreenForge Interactive 5-Track NLE Studio & Spring Auto-Zoom Demo](docs/assets/demo.gif)

</div>

---

## ScreenForge v0.6.0

Open the [browser editor](https://xixihhhh.github.io/screenforge/) and press **Space** to try the 16-second synthetic walkthrough. To edit your own recording, choose **Record / Import**, add optional cursor telemetry, webcam video or replacement audio, then select an MP4 or WebM.

| Workflow | Output | Where media lives |
| --- | --- | --- |
| Browser, including the cached PWA | VP9 WebM preview at 30 fps, up to 1280 px on the long edge, and Opus when audio is available | Session memory. Save the project JSON and keep the original recordings for relinking. |
| Local Studio or CLI | H.264/AAC MP4 up to 4K 60 fps, VP9/Opus WebM, or silent two-pass palette GIF | Local Studio saves SQLite state and original media in the workspace. The CLI also accepts an explicit input file. |
| Interchange | FCPXML 1.10, `shot-manifest.json` 1.0, `cutstudio.overlay.v1.json`, SRT and WebVTT | References and edit metadata. Deliver media separately and check the receiving editor's supported effects. |

The stage samples a 120 Hz spring simulation at each output frame. Preview and local export share Device Bezels (`none`, `macos-window`, `browser-chrome` with HTTPS lock icon, `phone-frame` with top earpiece island), 12 studio wallpapers, rounded corners, drop shadows, velocity-driven 3D perspective tilt with specular edge highlight, Smart Click Spotlight vignette (focus highlight circle + soft-edge dimming during click zooms), velocity-based blur, cursor, click ripples, webcam PiP, smooth fade-in/out keystroke HUD capsules, and captions. Fonts and antialiasing can vary by host. Browser export needs WebCodecs and a browser that decodes the chosen media. Browser rate changes can shift pitch. Use local FFmpeg for pitch-preserving speed changes and larger files.

Capture uses browser permission prompts. System audio depends on the capture surface and browser. Studio records pointer and keyboard events within its own page. For your own site you can opt into the recorder below. Import a `.cursor-track.json` file for other applications. This release has no native desktop companion or OS-wide input hooks.

### Studio presentation: Device Bezels, velocity 3D tilt, Smart Click Spotlight & keystroke HUD

Choose **`macos-window`** (traffic-light window controls & titlebar), **`browser-chrome`** (navigation controls, address bar & HTTPS security lock icon), **`phone-frame`** (metallic rounded chassis, top earpiece island & home indicator), or **`none`** under **Stage → Device Bezel**, paired with 12 gradient/mesh/solid wallpapers or a custom image. The outer canvas uses the aspect ratio in the top bar. Phone preserves the entire source between the top island and home bar.

Enable **Velocity 3D Tilt** (`0–100%` strength) to drive subtle, critically damped pitch/yaw perspective tilt and directional specular edge highlights directly from the 120 Hz spring camera velocity — strictly deterministic with zero jitter in both browser preview and FFmpeg renders. Enable **Click Spotlight Vignette** (`0–100%` dimming strength & adjustable highlight radius) so active click-zoom beats automatically illuminate the focus target with a soft-edge vignette synced across Canvas preview and FFmpeg renders. Under **Keys & Text**, toggle the **Keystroke HUD**, place capsules at `bottom-left`, `bottom-center`, or `bottom-right`, tune display duration (`450–4000 ms`), and insert or import timestamped shortcut badges (`⌘K`, `⇧⌘P`, `Enter`) with smooth fade-in/fade-out animation.

```bash
screenforge present demo.sforge.json -o styled.sforge.json \
  --bezel macos-window --wallpaper alpine-slate \
  --tilt-3d on --tilt-strength 0.6 \
  --spotlight on --spotlight-strength 0.6 --spotlight-radius 0.24 \
  --keystroke-position bottom-right --keystroke-duration 1500
```

For MP4, `--encoder auto` (default) and `hardware` test real H.264 packets at the requested size and frame rate with VideoToolbox, NVENC or VAAPI. VAAPI uses `/dev/dri/renderD128`. Both modes fall back to libx264 if the probe or encode fails. Choose `software` to skip probing. Check `encoder` and `encoderFallback` in the CLI JSON receipt, MCP result or local render job. A dry run plans software settings and makes no hardware claim.

Local FFmpeg `--audio-mastering` accepts `off` (default), `podcast-16lufs` or `clean-voice`. Both voice presets high-pass at 75 Hz and target −16 LUFS with a −1.5 dBTP ceiling and LRA 11 after the edits. Clean voice also reduces stationary noise and gates quiet passages. Measure the final file when delivery standards are strict. Silent GIF, absent audio and the browser preview bypass mastering.

### Follow clicks on your own demo page

Self-host [page-recorder.js](docs/page-recorder.js) alongside a top-level HTTP(S) demo page you have permission to record. The zero-dependency module requires a user gesture and an affirmative prompt each session. Mark controls or private regions with `data-sforge-ignore`. The recorder stays in memory, skips editable fields, composition, ordinary typing and AltGr, and stops on page exit or after 50,000 events. Stop before navigating. It records viewport-normalized clicks, wheel deltas and limited Ctrl/Command shortcuts. It never reads other tabs or frames.

```html
<button id="begin" data-sforge-ignore>Start</button>
<button id="finish" data-sforge-ignore disabled>Stop &amp; save</button>
<script type="module">
  import { startPageRecorder } from "./page-recorder.js";
  const begin = document.getElementById("begin");
  const finish = document.getElementById("finish");
  let session;
  begin.onclick = () => {
    session = startPageRecorder();
    begin.disabled = Boolean(session);
    finish.disabled = !session;
  };
  finish.onclick = () => {
    session?.download();
    finish.disabled = true;
    begin.disabled = false;
  };
</script>
```

Record the viewport alone. In **Record / Import → Import Local Media**, select the downloaded `.sforge-telemetry.json` first and then the matching video, or replace the active project's pointer, zooms and shortcuts. Undo restores the previous edit. If video started earlier, enter a positive offset in milliseconds. Coordinates assume the same uncropped viewport. Each distinct click time sets a spring target. The camera eases toward that point within the frame.

```bash
screenforge import-telemetry edit.sforge.json demo.sforge-telemetry.json -o focused.sforge.json --offset-ms 0
screenforge render focused.sforge.json --input capture.mp4 -o demo.mp4 --res 4k --encoder auto --audio-mastering clean-voice --json
```

### Hide an area before zooming

In **Stage → Source masks**, select **Draw mask** and drag over the preview. The rectangle stays fixed to the source video as the camera moves. Drag the amber handles to trim the interval or its center to shift it. **Move** repositions the rectangle in the preview. **Preview** jumps to the middle of its first visible interval after trimming. Expand a mask to edit source bounds, times and the outward margin in native pixels. By default it covers the entire recording. Check the beginning, end and fastest moves in the rendered file. For compressed or highly saturated edges, start with 8 extra source pixels and widen the selection if needed.

Use a top-level `redactionMasks` array in a project. Coordinates are fractions of the original frame from its top-left corner. This example covers the middle quarter of the width from 500 to 1500 ms.

```json
{
  "redactionMasks": [
    { "id": "account", "x": 0.375, "y": 0.4, "width": 0.25, "height": 0.2, "startMs": 500, "endMs": 1500, "paddingPx": 8 }
  ]
}
```

The interval uses the source clock, inclusive start and exclusive end. Rendering conservatively covers adjacent samples during seeks, frame-rate conversion and retiming. Optional `color` accepts an opaque six-digit hex value. The compositor replaces the selected pixels before cropping and sampling all motion trails. Local FFmpeg also protects timed regions before retiming. Invalid masks stop processing.

**Only the rendered screen layer is covered.** Keep original recordings, editable projects, FCPXML and source-linked manifests private. Review window titles, captions, webcam, audio, key labels and any moving details separately. Masks are fixed rectangles without tracking. Recheck after replacing media. Recorder controls are excluded from pointer telemetry. Text, Shift-only typing, composition and editable fields are excluded from key telemetry. Screen pixels and audio can still contain anything visible or audible during capture.

### Media, edits and recovery

Local Studio writes `.screenforge/projects.sqlite` and `.screenforge/assets/<sha256>.<ext>`. Back up both. It probes streams with ffprobe and checks file hashes before rendering. A missing or modified capture blocks export. Choose **Relink** for the affected track. Synthetic input requires an explicitly marked demo project or `--synthetic`.

Use a saved project ID from `GET /api/projects` and send the original bytes in the request body.

```bash
curl -f --data-binary @capture.mp4 -H 'Content-Type: video/mp4' \
  'http://127.0.0.1:4190/api/projects/my-project/media?kind=video'
```

Use `kind=webcam` for a second video or `kind=audio` for a replacement track. The response contains the asset ID, SHA-256, local path, probe data and updated project. GET and HEAD support byte ranges. Review local paths before sharing project JSON.

Auto Silence Cut intersects source-time silence with your existing clips. Disabling it restores the pre-cut snapshot with trims, speed and mute. Save a separate version before making further manual edits while the cut is enabled. Browser waveform analysis of recordings is limited to 64 MiB. Use the WAV analysis command for longer narration.

## Install Local Studio

Use Node.js 20 or newer, FFmpeg with H.264/VP9 support and ffprobe on PATH. Keep npm optional dependencies enabled for the native Canvas package. Start Studio in the directory that should hold your project library.

### Homebrew (macOS & Linux)

```bash
brew install xixihhhh/tap/screenforge
screenforge studio --port 4190
```

### Direct Pinned Release Tarball (Node.js >= 20, Zero Global Install)

```bash
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz screenforge --help
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz screenforge studio --port 4190
```

---

## CLI Workflow

```bash
# Launch the full Local Studio UI + REST/SSE API on http://127.0.0.1:4190
screenforge studio --port 4190

# Create a ready-to-edit 16s demo .sforge.json project
screenforge init-demo launch.sforge.json --silence-cut --bezel macos-window --tilt-3d on --tilt-strength 0.6

# Apply Device Bezel, wallpaper, velocity 3D tilt, and keystroke HUD presentation settings
screenforge present launch.sforge.json -o styled.sforge.json --bezel browser-chrome --window-url https://app.example.dev --keystroke-position bottom-right --keystroke-duration 1500

# Use an existing edit with its real recording
screenforge render edit.sforge.json --input capture.mp4 -o walkthrough.mp4 --res 1080p --fps 30

# Generate non-overlapping Zoom & Keystroke clips from raw .cursor-track.json
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# Detect dead-air pauses in a narration WAV file and compute time saved
screenforge silence-cut voiceover.wav -o cuts.json --threshold -34 --min-silence 450

# Render 4K 60fps MP4 or 2-Pass Bayer Palette GIF locally via FFmpeg
screenforge render launch.sforge.json -o launch-4k.mp4 --res 4k --fps 60
screenforge render launch.sforge.json -o launch-preview.gif --res gif --fps 15 --synthetic

# Export DaVinci Resolve / Final Cut Pro / CutBridge / CutStudio timelines & overlays
screenforge export-fcpxml launch.sforge.json -o launch.fcpxml --fps 60
screenforge export-manifest launch.sforge.json -o launch.shot-manifest.json
screenforge export-cutstudio launch.sforge.json -o launch.cutstudio.overlay.v1.json --fps 60
```

---

## 10-Tool Stdio MCP Server (Claude / Cursor / Codex)

Verify the [v0.6.0 tarball](https://github.com/xixihhhh/screenforge/releases/tag/v0.6.0) against SHA256SUMS.txt before installation. With the CLI on PATH, Claude Code can install the companion plugin using `/plugin install screenforge --marketplace xixihhhh/screenforge`.

Run `screenforge mcp` to let coding and creative agents generate demo timelines, configure studio bezels / 3D tilt / Click Spotlight / keystroke HUD, tune spring physics, cut silence, export FCPXML / CutStudio V2 overlays, and trigger local 4K FFmpeg renders.

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "npx",
      "args": [
        "-y",
        "--package",
        "https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz",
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
| `set_studio_presentation` | Configures Device Bezel (`none`/`macos-window`/`browser-chrome`/`phone-frame`), wallpaper, velocity 3D tilt, Smart Click Spotlight vignette, and Keystroke HUD placement/duration |
| `generate_auto_zoom` | Clusters `.cursor-track.json` hotspots into editable Zoom, Spotlight & Keystroke tracks |
| `evaluate_camera_path` | Integrates the 120Hz 2nd-order spring ODE camera, 3D tilt matrix, Spotlight state & motion blur vectors |
| `detect_silence_cuts` | Runs PCM RMS envelope dead-air detection and returns non-destructive cuts |
| `compile_ffmpeg_plan` | Describes the frame compositor and encoder passes (`1080p`, `4k`, `webm`, `gif`) |
| `render_project` | Executes local FFmpeg encoding to MP4, WebM, or 2-pass palette GIF |
| `export_fcpxml` | Exports valid FCPXML v1.10 with rational frame timing & keyframes |
| `export_shot_manifest` | Exports unified `shot-manifest.json` v1.0 for CutBridge / ClipForge / HotClip |
| `export_cutstudio_overlay` | Exports `cutstudio.overlay.v1.json` with bezel, 3D tilt, Click Spotlight, focus beats & Keystroke HUD for CutStudio V2 tracks |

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
│   ├── export/                   # FCPXML v1.10, shot-manifest.json v1.0, cutstudio.overlay.v1, SRT & WebVTT
│   ├── render/                   # Shared Canvas stage, FFmpeg decoder and encoder pipes
│   ├── storage/project-store.ts  # WASM SQLite (sql.js) persistent multi-project & render store
│   ├── server/index.ts           # Node HTTP, streamed media registration and SSE
│   ├── cli/index.ts              # Symlink-safe CLI binary (`screenforge`)
│   ├── mcp/server.ts             # Zero-dependency 10-tool JSON-RPC 2.0 stdio MCP server
│   └── browser-engine.ts         # 100% browser-safe entry (zero Node imports)
├── web/                          # React 18 + Vite 60fps Cinema Stage & 5-Track NLE Studio
├── docs/                         # Built Offline-First PWA (GitHub Pages + SW precache)
└── tests/{core,web,chrome}/      # Frame, audio, SQLite, API and Chrome checks
```

### Verification

Run from a source checkout. The last command uses installed Chrome and loopback port 4282. Capture tests use generated canvases and test tones so no personal desktop, microphone or camera is recorded.

```bash
npm ci
npm run typecheck
npm run build
npm test
npm audit --audit-level=high
npm run test:chrome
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
