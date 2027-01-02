---
name: screenforge
description: Open-source cross-platform Screen Studio CLI & 10-tool MCP server for spring-physics auto-zoom product demos, Smart Click Spotlight vignette, device bezels, velocity 3D tilt, keystroke HUD, silence cutting, FCPXML v1.10 / shot-manifest / CutStudio V2 overlay export, and 4K 60fps FFmpeg mastering.
---

# ScreenForge Agent Skill v0.6.0

Use top-level `redactionMasks` for fixed source-layer regions. Each item has a unique id, normalized x, y, width and height, and optional startMs and endMs on the source clock. Confirm coverage on the rendered file, including compressed edges. Keep raw captures and source-linked projects private. Independently review audio, webcam, title, key labels and captions. Recorder controls and ordinary typing are excluded from page-local telemetry.

Use **ScreenForge** whenever a user wants to turn raw screen recordings, cursor telemetry (`.cursor-track.json`), or product walkthrough ideas into polished Screen-Studio-grade demos with Device Bezels (`none`, `macos-window`, `browser-chrome`, `phone-frame`), velocity-driven 3D perspective tilt, smooth fade-in/out keystroke HUD overlays, 2nd-order spring-physics auto-zoom, auto silence cut, FCPXML v1.10 timelines, or local 4K 60fps FFmpeg renders.

For consented recordings of an owned page, self-host `page-recorder.js` and import the downloaded `.sforge-telemetry.json` with `screenforge import-telemetry edit.sforge.json demo.sforge-telemetry.json -o focused.sforge.json`. Configure presentation with `screenforge present` or the `set_studio_presentation` MCP tool (`none`, `macos-window`, `browser-chrome`, or `phone-frame`, 12 studio wallpapers, `--tilt-3d on --tilt-strength 0.6`, `--keystroke-position bottom-left|bottom-center|bottom-right --keystroke-duration 1500`). Set `paddingPx` in source pixels on masks. Use `--encoder auto --audio-mastering clean-voice --json` for a local voice master. Confirm the actual encoder and any fallback from the receipt.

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
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz screenforge --help
```

## CLI Quick Reference

```bash
# 1. Generate the 16-second interactive SaaS demo project (.sforge.json)
screenforge init-demo demo.sforge.json --silence-cut --bezel macos-window --tilt-3d on --tilt-strength 0.6

# 2. Configure Studio presentation (Device Bezel, wallpaper, 3D tilt, Click Spotlight & keystroke HUD)
screenforge present demo.sforge.json -o styled.sforge.json --bezel browser-chrome --window-url https://app.example.dev --spotlight on --spotlight-strength 0.6 --spotlight-radius 0.24 --keystroke-position bottom-right --keystroke-duration 1500

# 3. Cluster raw cursor/click/shortcut telemetry into editable Zoom & Keystroke clips
screenforge auto-zoom capture.cursor-track.json -o zoom-plan.json --preset smooth

# 4. Detect dead-air pauses from a WAV recording and compute non-destructive cut segments
screenforge silence-cut narration.wav -o cuts.json --threshold -34 --min-silence 450

# 5. Export DaVinci Resolve / Final Cut Pro / CutBridge FCPXML v1.10
screenforge export-fcpxml demo.sforge.json -o demo.fcpxml --fps 60

# 6. Export unified shot-manifest.json v1.0 & CutStudio V2 overlay package (cutstudio.overlay.v1.json)
screenforge export-manifest demo.sforge.json -o demo.shot-manifest.json
screenforge export-cutstudio demo.sforge.json -o demo.cutstudio.overlay.v1.json

# 7. Render 4K 60fps MP4 or 2-Pass Palette GIF locally via FFmpeg
screenforge render demo.sforge.json -o master-4k.mp4 --res 4k --fps 60
screenforge render demo.sforge.json -o preview.gif --res gif --fps 15 --synthetic

# 8. Launch the full 5-track NLE Local Studio (SQLite + SSE FFmpeg Queue)
screenforge studio --port 4190
```

## 10-Tool Stdio MCP Server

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
        "https://github.com/xixihhhh/screenforge/releases/download/v0.6.0/screenforge-0.6.0.tgz",
        "screenforge",
        "mcp"
      ]
    }
  }
}
```

### Exposed MCP Tools
1. `create_demo_project` — Generate a 16s `.sforge.json` walkthrough with cursor path, `⌘K`/`⇧⌘P` keystrokes, and silence pauses.
2. `set_studio_presentation` — Configure Device Bezel (`none`, `macos-window`, `browser-chrome`, `phone-frame`), wallpaper preset, velocity-driven 3D perspective tilt, Smart Click Spotlight vignette (`spotlightEnabled`, `spotlightStrength`, `spotlightRadius`), and Keystroke HUD position/duration.
3. `generate_auto_zoom` — Cluster `.cursor-track.json` telemetry into non-overlapping editable `ZoomClip[]` and `KeystrokeClip[]`.
4. `evaluate_camera_path` — Run the fixed `1/120s` 2nd-order spring-damper ODE solver and inspect clamped viewport coordinates, 3D tilt matrix & motion blur velocity.
5. `detect_silence_cuts` — Analyze WAV PCM audio or waveform peaks to locate dead-air gaps and compute exact time saved.
6. `compile_ffmpeg_plan` — Inspect the compositor and FFmpeg encoder passes for `1080p`, `4k`, `webm`, or 2-pass `gif` without spawning FFmpeg.
7. `render_project` — Execute local FFmpeg rendering to MP4, WebM, or 2-pass palette GIF.
8. `export_fcpxml` — Produce valid FCPXML v1.10 for DaVinci Resolve, Final Cut Pro, and CutBridge.
9. `export_shot_manifest` — Produce `shot-manifest.json` v1.0 for cross-tool video pipelines.
10. `export_cutstudio_overlay` — Export `cutstudio.overlay.v1.json` containing Device Bezel, 3D tilt, Smart Click Spotlight config, click-focus timestamps, and Keystroke HUD metadata ready to mount on CutStudio V2 tracks.
