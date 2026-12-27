---
name: screenforge
description: Open-source cross-platform Screen Studio CLI & 8-tool MCP server for spring-physics auto-zoom product demos, silence cutting, FCPXML v1.10 / shot-manifest export, and 4K 60fps FFmpeg mastering.
---

# ScreenForge Agent Skill v0.4.0

Use top-level `redactionMasks` for fixed source-layer regions. Each item has a unique id, normalized x, y, width and height, and optional startMs and endMs on the source clock. Confirm coverage on the rendered file, including compressed edges. Keep raw captures and source-linked projects private. Independently review audio, webcam, title, key labels and captions. Recorder controls and ordinary typing are excluded from page-local telemetry.

Use **ScreenForge** whenever a user wants to turn raw screen recordings, cursor telemetry (`.cursor-track.json`), or product walkthrough ideas into polished Screen-Studio-grade demos with 2nd-order spring-physics auto-zoom, auto silence cut, keystroke HUD overlays, FCPXML v1.10 timelines, or local 4K 60fps FFmpeg renders.

For consented recordings of an owned page, self-host `page-recorder.js` and import the downloaded `.sforge-telemetry.json` with `screenforge import-telemetry edit.sforge.json demo.sforge-telemetry.json -o focused.sforge.json`. Choose `browser`, `macos` or `phone` for the stage frame. Set `paddingPx` in source pixels on masks. Use `--encoder auto --audio-mastering clean-voice --json` for a local voice master. Confirm the actual encoder and any fallback from the receipt.

## Media contract

- In local Studio, save the project, then POST raw bytes to `/api/projects/:id/media?kind=video`. Use `webcam` for PiP and `audio` for a replacement track. Persist the returned project and keep both SQLite and the assets directory.
- For an external project use `screenforge render edit.sforge.json --input capture.mp4 -o result.mp4 --res 1080p --fps 30`. If a binding is missing or its digest changed, relink it before rendering. Reserve `--synthetic` for explicitly requested demos.
- Browser export is a WebCodecs VP9/Opus preview up to 1280 pixels on the long edge at 30 fps. Browser sessions need original files when reopened. Local renders require FFmpeg, ffprobe and the platform-specific Canvas package installed by npm.
- The 120 Hz spring compositor renders frames, overlays and captions. The raw FFmpeg plan consumes RGBA from the compositor. Execute `render_project` or the CLI for a finished video.
- Browser input telemetry is page-local. Import a cursor sidecar for other applications. Manifest shots contain primary visuals and output-time subtitles, with application settings under `metadata.screenforge`.
- Run `npm test` after building, then `npm run test:chrome` with installed Chrome to verify capture bytes, offline rendering and asset recovery.

## Installation

```bash
# macOS / Linux via Homebrew
brew install xixihhhh/tap/screenforge

# Or run directly via pinned GitHub Release tarball (cross-platform Node >= 20)
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.4.0/screenforge-0.4.0.tgz screenforge --help
```

## CLI Quick Reference

```bash
# 1. Generate the 16-second interactive SaaS demo project (.sforge.json)
screenforge init-demo demo.sforge.json --silence-cut

# 2. Cluster raw cursor/click/shortcut telemetry into editable Zoom & Keystroke clips
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# 3. Detect dead-air pauses from a WAV recording and compute non-destructive cut segments
screenforge silence-cut narration.wav -o cuts.json --threshold -34 --min-silence 450

# 4. Export DaVinci Resolve / Final Cut Pro / CutBridge FCPXML v1.10
screenforge export-fcpxml demo.sforge.json -o demo.fcpxml --fps 60

# 5. Export unified shot-manifest.json v1.0 (interoperable with CutBridge / ClipForge / HotClip)
screenforge export-manifest demo.sforge.json -o demo.shot-manifest.json

# 6. Render 4K 60fps MP4 or 2-Pass Palette GIF locally via FFmpeg
screenforge render demo.sforge.json -o master-4k.mp4 --res 4k --fps 60
screenforge render demo.sforge.json -o preview.gif --res gif --fps 15 --synthetic

# 7. Launch the full 5-track NLE Local Studio (SQLite + SSE FFmpeg Queue)
screenforge studio --port 4190
```

## 8-Tool Stdio MCP Server

Configure in Claude Desktop, Cursor, or any MCP client using the Homebrew binary or pinned release tarball:

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "screenforge",
      "args": ["mcp"]
    }
  }
}
```

Or without global installation:

```json
{
  "mcpServers": {
    "screenforge": {
      "command": "npx",
      "args": [
        "-y",
        "--package",
        "https://github.com/xixihhhh/screenforge/releases/download/v0.4.0/screenforge-0.4.0.tgz",
        "screenforge",
        "mcp"
      ]
    }
  }
}
```

### Exposed MCP Tools
1. `create_demo_project` — Generate a 16s `.sforge.json` walkthrough with cursor path, `⌘K`/`⇧⌘P` keystrokes, and silence pauses.
2. `generate_auto_zoom` — Cluster `.cursor-track.json` telemetry into non-overlapping editable `ZoomClip[]` and `KeystrokeClip[]`.
3. `evaluate_camera_path` — Run the fixed `1/120s` 2nd-order spring-damper ODE solver and inspect clamped viewport coordinates & motion blur velocity.
4. `detect_silence_cuts` — Analyze WAV PCM audio or waveform peaks to locate dead-air gaps and compute exact time saved.
5. `compile_ffmpeg_plan` — Inspect the compositor and FFmpeg encoder passes for `1080p`, `4k`, `webm`, or 2-pass `gif` without spawning FFmpeg.
6. `render_project` — Execute local FFmpeg rendering to MP4, WebM, or 2-pass palette GIF.
7. `export_fcpxml` — Produce valid FCPXML v1.10 for DaVinci Resolve, Final Cut Pro, and CutBridge.
8. `export_shot_manifest` — Produce `shot-manifest.json` v1.0 for cross-tool video pipelines.
