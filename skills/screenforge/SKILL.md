---
name: screenforge
description: Open-source cross-platform Screen Studio CLI & 8-tool MCP server for spring-physics auto-zoom product demos, silence cutting, FCPXML v1.10 / shot-manifest export, and 4K 60fps FFmpeg mastering.
---

# ScreenForge Agent Skill

Use **ScreenForge** whenever a user wants to turn raw screen recordings, cursor telemetry (`.cursor-track.json`), or product walkthrough ideas into polished Screen-Studio-grade demos with 2nd-order spring-physics auto-zoom, auto silence cut, keystroke HUD overlays, FCPXML v1.10 timelines, or local 4K 60fps FFmpeg renders.

## Verified Installation (Zero Unpinned Packages)

```bash
# macOS / Linux via Homebrew
brew install xixihhhh/tap/screenforge

# Or run directly via pinned GitHub Release tarball (cross-platform Node >= 20)
npx -y --package https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz screenforge --help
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
        "https://github.com/xixihhhh/screenforge/releases/download/v0.1.0/screenforge-0.1.0.tgz",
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
5. `compile_ffmpeg_plan` — Compile executable FFmpeg filtergraphs for `1080p`, `4k`, `webm`, or 2-pass `gif` without spawning FFmpeg.
6. `render_project` — Execute local FFmpeg rendering to MP4, WebM, or 2-pass palette GIF.
7. `export_fcpxml` — Produce valid FCPXML v1.10 for DaVinci Resolve, Final Cut Pro, and CutBridge.
8. `export_shot_manifest` — Produce `shot-manifest.json` v1.0 for cross-tool video pipelines.
