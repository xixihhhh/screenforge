/**
 * ScreenForge Zero-Dependency 10-Tool Stdio MCP Server (`screenforge mcp`).
 *
 * Implements JSON-RPC 2.0 over stdio supporting BOTH LSP `Content-Length` framing
 * and newline-delimited JSON-RPC frames.
 *
 * Exposes 10 composable product-demo mastering tools:
 * 1. `create_demo_project`
 * 2. `set_studio_presentation`
 * 3. `generate_auto_zoom`
 * 4. `evaluate_camera_path`
 * 5. `detect_silence_cuts`
 * 6. `compile_ffmpeg_plan`
 * 7. `render_project`
 * 8. `export_fcpxml`
 * 9. `export_shot_manifest`
 * 10. `export_cutstudio_overlay`
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type KeystrokePosition,
  type RenderPreset,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
  type StudioPresentationPatch,
  WALLPAPER_PRESETS,
  type WallpaperPresetId,
  type WindowFrameStyle,
  applyStudioPresentation,
  normalizeProject,
} from "../types/project.js";
import { type AutoZoomOptions, generateAutoZoom, parseCursorTrack } from "../engine/auto-zoom.js";
import { createDemoProject } from "../engine/demo-project.js";
import {
  detectSilenceFromPeaks,
  detectSilenceFromSamples,
  detectSilenceFromWav,
  synthesizeDemoSpeechPcm,
} from "../engine/silence-cut.js";
import { evaluateCameraTimeline } from "../engine/spring-camera.js";
import { exportFcpxml } from "../export/fcpxml.js";
import { exportShotManifest } from "../export/shot-manifest.js";
import { exportCutStudioOverlay } from "../export/cutstudio-overlay.js";
import { buildFfmpegRenderPlan, renderSettings } from "../render/ffmpeg-plan.js";
import { renderProjectWithFfmpeg } from "../render/ffmpeg-renderer.js";

export const MCP_PROTOCOL_VERSION = "2024-11-05";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

export const SCREENFORGE_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "create_demo_project",
    description:
      "Generate ScreenForge's 16-second interactive SaaS/IDE demo `.sforge.json` project with realistic cursor trajectory, ⌘K/⇧⌘P keystroke HUD, spring auto-zoom clips, and 2 deliberate dead-air silence pauses.",
    annotations: {
      title: "Create Demo Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Optional project ID." },
        name: { type: "string", description: "Optional project title." },
        applySilenceCut: {
          type: "boolean",
          description: "If true, pre-applies non-destructive silence cuts to videoSegments.",
        },
        outputPath: {
          type: "string",
          description: "Optional path to write the generated `.sforge.json` file on disk.",
        },
      },
    },
  },
  {
    name: "set_studio_presentation",
    description:
      "Configure ScreenForge studio presentation on a `.sforge.json` project: Device Bezel (`none`, `macos-window`, `browser-chrome`, `phone-frame`), wallpaper preset, corner radius & shadow, velocity-driven 3D perspective tilt (`tilt3dEnabled`, `tilt3dStrength`), Smart Click Spotlight vignette (`spotlightEnabled`, `spotlightStrength`, `spotlightRadius`), and Keystroke HUD overlay (`keystrokeEnabled`, `keystrokePosition`, `keystrokeDisplayMs`, `keystrokeFadeMs`).",
    annotations: {
      title: "Set Studio Presentation",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        outputPath: { type: "string", description: "Optional path to write updated `.sforge.json` on disk." },
        bezel: {
          type: "string",
          enum: ["none", "macos-window", "browser-chrome", "phone-frame", "macos", "browser", "phone", "minimal"],
          description: "Device bezel frame style.",
        },
        windowFrame: {
          type: "string",
          enum: ["none", "macos-window", "browser-chrome", "phone-frame", "macos", "browser", "phone", "minimal"],
          description: "Alias for bezel.",
        },
        windowTitle: { type: "string", description: "Window title displayed in macOS bezel." },
        windowUrl: { type: "string", description: "Address bar URL displayed in browser-chrome bezel." },
        wallpaperPreset: {
          type: "string",
          enum: Object.keys(WALLPAPER_PRESETS),
          description: "Studio wallpaper preset ID.",
        },
        backgroundHex: { type: "string", description: "Six-digit custom hex backdrop color (e.g. #172030)." },
        paddingPct: { type: "number", description: "Stage outer padding percentage (0..24)." },
        cornerRadius: { type: "number", description: "Window corner radius in px (0..48)." },
        shadowStrength: { type: "number", description: "Drop shadow strength (0..1)." },
        tilt3dEnabled: { type: "boolean", description: "Enable velocity-driven 3D perspective tilt." },
        tilt3dStrength: { type: "number", description: "Velocity-driven 3D tilt intensity (0..1)." },
        spotlightEnabled: { type: "boolean", description: "Enable Smart Click Spotlight vignette during active click focus zoom." },
        spotlightStrength: { type: "number", description: "Smart Click Spotlight dimming intensity (0..1)." },
        spotlightRadius: { type: "number", description: "Smart Click Spotlight highlight circle radius fraction (0.08..0.55)." },
        keystrokeEnabled: { type: "boolean", description: "Enable Keystroke HUD overlay." },
        keystrokePosition: {
          type: "string",
          enum: ["bottom-left", "bottom-center", "bottom-right", "top-center"],
          description: "Keystroke HUD overlay placement.",
        },
        keystrokeDisplayMs: { type: "number", description: "Keystroke HUD display duration in ms (450..4000)." },
        keystrokeFadeMs: { type: "number", description: "Keystroke HUD fade-in/out duration in ms (60..400)." },
      },
    },
  },
  {
    name: "generate_auto_zoom",
    description:
      "Cluster raw `.cursor-track.json` move/click/scroll/keydown telemetry into non-overlapping editable Zoom Clips and grouped Keystroke HUD Badges (⌘K, ⇧⌘P, ⌘↵).",
    annotations: {
      title: "Generate Auto-Zoom Clips",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        cursorTrackPath: { type: "string", description: "Path to `.cursor-track.json` file." },
        cursorTrack: { type: "object", description: "Inline cursorTrack JSON object." },
        minScale: { type: "number", description: "Minimum zoom magnification (1.1..3.5)." },
        maxScale: { type: "number", description: "Maximum zoom magnification (1.1..3.5)." },
        springPreset: {
          type: "string",
          enum: ["snappy", "smooth", "cinematic", "mechanical"],
        },
      },
    },
  },
  {
    name: "evaluate_camera_path",
    description:
      "Run the deterministic 2nd-order spring-damper ODE camera physics engine (fixed 1/120s sub-stepping) over a `.sforge.json` project, returning clamped viewport coordinates, velocity vectors, motion blur magnitude, and active click ripples.",
    annotations: {
      title: "Evaluate Spring Camera Path",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        fps: { type: "number", description: "Sampling frame rate (default: 30)." },
        maxSamples: { type: "number", description: "Maximum sample frames returned (default: 40)." },
      },
    },
  },
  {
    name: "detect_silence_cuts",
    description:
      "Analyze a PCM WAV file (or waveform peaks / synthetic demo audio) with RMS envelope detection to locate dead-air pauses, compute non-destructive videoSegments, and calculate time saved.",
    annotations: {
      title: "Detect Silence Cuts",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        wavPath: { type: "string", description: "Path to a RIFF WAV audio file." },
        waveformPeaks: {
          type: "array",
          items: { type: "number" },
          description: "Optional precomputed [0..1] waveform peaks.",
        },
        durationMs: { type: "number", description: "Duration in ms (used with waveformPeaks or demo)." },
        thresholdDb: { type: "number", description: "Silence threshold in dBFS (default: -34)." },
        minSilenceMs: { type: "number", description: "Minimum pause duration in ms (default: 450)." },
        paddingMs: { type: "number", description: "Natural breathing margin in ms (default: 120)." },
      },
    },
  },
  {
    name: "compile_ffmpeg_plan",
    description:
      "Compile a `.sforge.json` project into a frame-compositor and FFmpeg encoder plan for 1080p MP4, 4K 60fps MP4, WebM, or 2-pass palette GIF without executing FFmpeg.",
    annotations: {
      title: "Compile FFmpeg Render Plan",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        preset: { type: "string", enum: ["1080p", "4k", "webm", "gif"] },
        fps: { type: "number" },
        inputVideoPath: { type: "string" },
        outputPath: { type: "string" },
        useSyntheticInput: { type: "boolean" },
        encoder: { type: "string", enum: ["auto", "software", "hardware"] },
        audioMastering: { type: "string", enum: ["off", "podcast-16lufs", "clean-voice"] },
      },
    },
  },
  {
    name: "render_project",
    description:
      "Render a `.sforge.json` project locally via FFmpeg to 1080p/4K MP4, WebM, or 2-pass palette GIF (supports real capture input or explicit synthetic Studio demo input).",
    annotations: {
      title: "Render Video Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        inputVideoPath: { type: "string", description: "Path to source video file." },
        outputPath: { type: "string", description: "Destination video/GIF path." },
        preset: { type: "string", enum: ["1080p", "4k", "webm", "gif"] },
        fps: { type: "number" },
        useSyntheticInput: { type: "boolean" },
        encoder: { type: "string", enum: ["auto", "software", "hardware"] },
        audioMastering: { type: "string", enum: ["off", "podcast-16lufs", "clean-voice"] },
        dryRun: { type: "boolean" },
      },
      required: ["outputPath"],
    },
  },
  {
    name: "export_fcpxml",
    description:
      "Export a `.sforge.json` project as DaVinci Resolve, Final Cut Pro & CutBridge-compatible FCPXML v1.10 with rational frame timing, spring camera keyframes, Webcam PiP, captions, and markers.",
    annotations: {
      title: "Export FCPXML Timeline",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        fps: { type: "number" },
        outputPath: { type: "string", description: "Optional `.fcpxml` path to write on disk." },
      },
    },
  },
  {
    name: "export_shot_manifest",
    description:
      "Export a `.sforge.json` project as unified `shot-manifest.json` v1.0 interoperable with CutBridge, ClipForge, and HotClip.",
    annotations: {
      title: "Export Shot Manifest",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        outputPath: { type: "string", description: "Optional output path on disk." },
      },
    },
  },
  {
    name: "export_cutstudio_overlay",
    description:
      "Export a `.sforge.json` project as a `cutstudio.overlay.v1` JSON overlay package containing Device Bezel, velocity 3D tilt, Smart Click Spotlight vignette config, click-focus timestamps, and Keystroke HUD metadata ready to attach to CutStudio V2 overlay tracks.",
    annotations: {
      title: "Export CutStudio Overlay Package",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "Path to `.sforge.json` file." },
        project: { type: "object", description: "Inline ScreenForge project JSON." },
        fps: { type: "number", description: "Optional output frame rate override." },
        trackId: { type: "string", description: "Optional CutStudio target V2 track ID." },
        outputPath: { type: "string", description: "Optional `.cutstudio.overlay.v1.json` output path on disk." },
      },
    },
  },
];

function loadProjectFromArgs(args: Record<string, unknown>): ScreenForgeProject {
  if (typeof args.projectPath === "string" && args.projectPath.trim()) {
    const raw = readFileSync(resolve(args.projectPath), "utf8");
    return normalizeProject(JSON.parse(raw) as Partial<ScreenForgeProject>);
  }
  if (args.project && typeof args.project === "object") {
    return normalizeProject(args.project as Partial<ScreenForgeProject>);
  }
  return createDemoProject();
}

function extractPresentationFromArgs(args: Record<string, unknown>): StudioPresentationPatch | null {
  const src =
    args.presentation && typeof args.presentation === "object" && !Array.isArray(args.presentation)
      ? (args.presentation as Record<string, unknown>)
      : args;
  const patch: StudioPresentationPatch = {};
  if (typeof src.bezel === "string") patch.bezel = src.bezel as WindowFrameStyle;
  if (typeof src.windowFrame === "string") patch.windowFrame = src.windowFrame as WindowFrameStyle;
  if (typeof src.windowTitle === "string") patch.windowTitle = src.windowTitle;
  if (typeof src.windowUrl === "string") patch.windowUrl = src.windowUrl;
  if (typeof src.wallpaperPreset === "string") patch.wallpaperPreset = src.wallpaperPreset as WallpaperPresetId;
  if (typeof src.backgroundHex === "string") patch.backgroundHex = src.backgroundHex;
  if (typeof src.paddingPct === "number") patch.paddingPct = src.paddingPct;
  if (typeof src.cornerRadius === "number") patch.cornerRadius = src.cornerRadius;
  if (typeof src.shadowStrength === "number") patch.shadowStrength = src.shadowStrength;
  if (typeof src.tilt3dEnabled === "boolean") patch.tilt3dEnabled = src.tilt3dEnabled;
  if (typeof src.tilt3dStrength === "number") patch.tilt3dStrength = src.tilt3dStrength;
  if (typeof src.spotlightEnabled === "boolean") patch.spotlightEnabled = src.spotlightEnabled;
  if (typeof src.spotlightStrength === "number") patch.spotlightStrength = src.spotlightStrength;
  if (typeof src.spotlightRadius === "number") patch.spotlightRadius = src.spotlightRadius;
  if (typeof src.keystrokeEnabled === "boolean") patch.keystrokeEnabled = src.keystrokeEnabled;
  if (typeof src.keystrokePosition === "string") patch.keystrokePosition = src.keystrokePosition as KeystrokePosition;
  if (typeof src.keystrokeDisplayMs === "number") patch.keystrokeDisplayMs = src.keystrokeDisplayMs;
  if (typeof src.keystrokeFadeMs === "number") patch.keystrokeFadeMs = src.keystrokeFadeMs;
  return Object.keys(patch).length > 0 ? patch : null;
}

function writeIfRequested(outputPath: unknown, content: string): string | undefined {
  if (typeof outputPath !== "string" || !outputPath.trim()) return undefined;
  const abs = resolve(outputPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
  return abs;
}

export async function executeMcpTool(
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  switch (toolName) {
    case "create_demo_project": {
      const project = createDemoProject({
        id: typeof args.id === "string" ? args.id : undefined,
        name: typeof args.name === "string" ? args.name : undefined,
        applySilenceCut: Boolean(args.applySilenceCut),
      });
      const writtenPath = writeIfRequested(args.outputPath, `${JSON.stringify(project, null, 2)}\n`);
      return {
        project,
        ...(writtenPath ? { outputPath: writtenPath } : {}),
      };
    }

    case "set_studio_presentation": {
      const base = loadProjectFromArgs(args);
      const patch = extractPresentationFromArgs(args);
      const project = patch ? applyStudioPresentation(base, patch) : base;
      const writtenPath = writeIfRequested(args.outputPath, `${JSON.stringify(project, null, 2)}\n`);
      return {
        project,
        stage: project.stage,
        keystrokeCount: project.keystrokes.length,
        ...(writtenPath ? { outputPath: writtenPath } : {}),
      };
    }

    case "generate_auto_zoom": {
      let trackRaw: unknown = args.cursorTrack;
      if (!trackRaw && typeof args.cursorTrackPath === "string") {
        trackRaw = JSON.parse(readFileSync(resolve(args.cursorTrackPath), "utf8")) as unknown;
      }
      if (!trackRaw) {
        trackRaw = createDemoProject().cursorTrack;
      }
      const track = parseCursorTrack(trackRaw);
      const options: AutoZoomOptions = {
        minScale: typeof args.minScale === "number" ? args.minScale : undefined,
        maxScale: typeof args.maxScale === "number" ? args.maxScale : undefined,
        springPreset:
          typeof args.springPreset === "string"
            ? (args.springPreset as AutoZoomOptions["springPreset"])
            : undefined,
      };
      return generateAutoZoom(track, options);
    }

    case "evaluate_camera_path": {
      const project = loadProjectFromArgs(args);
      const fps = typeof args.fps === "number" ? args.fps : 30;
      const maxSamples = typeof args.maxSamples === "number" ? Math.max(2, Math.round(args.maxSamples)) : 40;
      const frames = evaluateCameraTimeline(project, fps);
      const step = Math.max(1, Math.floor(frames.length / maxSamples));
      const sampled = frames.filter((_, idx) => idx % step === 0 || idx === frames.length - 1);
      const maxScaleObserved = frames.reduce((acc, f) => Math.max(acc, f.scale), 1);
      const maxSpeedObserved = frames.reduce((acc, f) => Math.max(acc, f.speed), 0);
      const maxTiltPitchDeg = frames.reduce((acc, f) => Math.max(acc, Math.abs(f.tilt3d.pitchDeg)), 0);
      const maxTiltYawDeg = frames.reduce((acc, f) => Math.max(acc, Math.abs(f.tilt3d.yawDeg)), 0);
      return {
        projectId: project.id,
        fps,
        totalFrames: frames.length,
        maxScaleObserved: Math.round(maxScaleObserved * 1000) / 1000,
        maxSpeedObserved: Math.round(maxSpeedObserved * 1000) / 1000,
        maxTiltPitchDeg: Math.round(maxTiltPitchDeg * 1000) / 1000,
        maxTiltYawDeg: Math.round(maxTiltYawDeg * 1000) / 1000,
        samples: sampled,
      };
    }

    case "detect_silence_cuts": {
      const thresholdDb = typeof args.thresholdDb === "number" ? args.thresholdDb : -34;
      const minSilenceMs = typeof args.minSilenceMs === "number" ? args.minSilenceMs : 450;
      const paddingMs = typeof args.paddingMs === "number" ? args.paddingMs : 120;

      if (typeof args.wavPath === "string" && args.wavPath.trim()) {
        const bytes = readFileSync(resolve(args.wavPath));
        return detectSilenceFromWav(bytes, { thresholdDb, minSilenceMs, paddingMs });
      }
      if (Array.isArray(args.waveformPeaks)) {
        const peaks = args.waveformPeaks.map(Number).filter(Number.isFinite);
        const durationMs = typeof args.durationMs === "number" ? args.durationMs : 16000;
        return detectSilenceFromPeaks(peaks, durationMs, { thresholdDb, minSilenceMs, paddingMs });
      }
      const durationMs = typeof args.durationMs === "number" ? args.durationMs : 16000;
      const samples = synthesizeDemoSpeechPcm(durationMs, 16000);
      return detectSilenceFromSamples(samples, 16000, { thresholdDb, minSilenceMs, paddingMs });
    }

    case "compile_ffmpeg_plan": {
      const pres = extractPresentationFromArgs(args);
      const project = pres ? applyStudioPresentation(loadProjectFromArgs(args), pres) : loadProjectFromArgs(args);
      const preset = (
        args.preset === "4k" || args.preset === "webm" || args.preset === "gif"
          ? args.preset
          : "1080p"
      ) as RenderPreset;
      return buildFfmpegRenderPlan(project, {
        preset,
        ...renderSettings(args.encoder, args.audioMastering),
        fps: typeof args.fps === "number" ? args.fps : undefined,
        inputVideoPath: typeof args.inputVideoPath === "string" ? args.inputVideoPath : undefined,
        outputPath: typeof args.outputPath === "string" ? args.outputPath : undefined,
        useSyntheticInput:
          typeof args.useSyntheticInput === "boolean" ? args.useSyntheticInput : undefined,
      });
    }

    case "render_project": {
      const pres = extractPresentationFromArgs(args);
      const project = pres ? applyStudioPresentation(loadProjectFromArgs(args), pres) : loadProjectFromArgs(args);
      if (typeof args.outputPath !== "string" || !args.outputPath.trim()) {
        throw new Error("render_project requires 'outputPath'.");
      }
      const preset = (
        args.preset === "4k" || args.preset === "webm" || args.preset === "gif"
          ? args.preset
          : "1080p"
      ) as RenderPreset;
      return await renderProjectWithFfmpeg(project, {
        preset,
        ...renderSettings(args.encoder, args.audioMastering),
        fps: typeof args.fps === "number" ? args.fps : undefined,
        inputVideoPath: typeof args.inputVideoPath === "string" ? args.inputVideoPath : undefined,
        outputPath: args.outputPath,
        useSyntheticInput:
          typeof args.useSyntheticInput === "boolean" ? args.useSyntheticInput : undefined,
        dryRun: Boolean(args.dryRun),
      });
    }

    case "export_fcpxml": {
      const project = loadProjectFromArgs(args);
      const xml = exportFcpxml(project, {
        fps: typeof args.fps === "number" ? args.fps : undefined,
      });
      const writtenPath = writeIfRequested(args.outputPath, xml);
      return {
        fcpxml: xml,
        bytes: Buffer.byteLength(xml),
        ...(writtenPath ? { outputPath: writtenPath } : {}),
      };
    }

    case "export_shot_manifest": {
      const project = loadProjectFromArgs(args);
      const manifest = exportShotManifest(project);
      const writtenPath = writeIfRequested(args.outputPath, `${JSON.stringify(manifest, null, 2)}\n`);
      return {
        manifest,
        ...(writtenPath ? { outputPath: writtenPath } : {}),
      };
    }

    case "export_cutstudio_overlay": {
      const project = loadProjectFromArgs(args);
      const overlay = exportCutStudioOverlay(project, {
        fps: typeof args.fps === "number" ? args.fps : undefined,
        trackId: typeof args.trackId === "string" ? args.trackId : undefined,
      });
      const writtenPath = writeIfRequested(args.outputPath, `${JSON.stringify(overlay, null, 2)}\n`);
      return {
        overlay,
        ...(writtenPath ? { outputPath: writtenPath } : {}),
      };
    }

    default:
      throw new Error(`Unknown MCP tool: '${toolName}'`);
  }
}

export async function handleMcpRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const method = req.method ?? "";

  if (method === "notifications/initialized" || method === "initialized") {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: "screenforge",
          version: SCREENFORGE_VERSION,
        },
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: SCREENFORGE_MCP_TOOLS,
      },
    };
  }

  if (method === "tools/call") {
    const params = req.params ?? {};
    const toolName = String(params.name ?? "");
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    try {
      const data = await executeMcpTool(toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
          isError: false,
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `Error: ${(err as Error).message}` }],
          isError: true,
        },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  };
}

function writeFramedResponse(response: JsonRpcResponse, useContentLength: boolean): void {
  const json = JSON.stringify(response);
  if (useContentLength) {
    const header = `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n`;
    process.stdout.write(header + json);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

/**
 * Starts the stdio JSON-RPC 2.0 MCP server loop.
 */
export function startMcpStdioServer(): void {
  let buffer = Buffer.alloc(0);

  const processBuffer = async () => {
    while (buffer.length > 0) {
      // Skip leading blank whitespace/newlines
      let offset = 0;
      while (
        offset < buffer.length &&
        (buffer[offset] === 0x0a || buffer[offset] === 0x0d || buffer[offset] === 0x20 || buffer[offset] === 0x09)
      ) {
        offset += 1;
      }
      if (offset > 0) {
        buffer = buffer.subarray(offset);
      }
      if (buffer.length === 0) break;

      // Mode A: LSP Content-Length header framing
      if (buffer.subarray(0, 15).toString("ascii").toLowerCase().startsWith("content-length:")) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        const sepLen = headerEnd >= 0 ? 4 : 2;
        const altHeaderEnd = headerEnd >= 0 ? headerEnd : buffer.indexOf("\n\n");
        if (altHeaderEnd < 0) break;

        const headerStr = buffer.subarray(0, altHeaderEnd).toString("ascii");
        const match = headerStr.match(/content-length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(altHeaderEnd + sepLen);
          continue;
        }
        const bodyLen = Number(match[1]);
        const bodyStart = altHeaderEnd + sepLen;
        if (buffer.length < bodyStart + bodyLen) break;

        const bodyStr = buffer.subarray(bodyStart, bodyStart + bodyLen).toString("utf8");
        buffer = buffer.subarray(bodyStart + bodyLen);

        try {
          const req = JSON.parse(bodyStr) as JsonRpcRequest;
          const res = await handleMcpRequest(req);
          if (res) writeFramedResponse(res, true);
        } catch (err) {
          writeFramedResponse(
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: `Parse error: ${(err as Error).message}` },
            },
            true,
          );
        }
        continue;
      }

      // Mode B: Newline-delimited JSON-RPC framing
      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx < 0) break;
      const line = buffer.subarray(0, nlIdx).toString("utf8").trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (!line) continue;

      try {
        const req = JSON.parse(line) as JsonRpcRequest;
        const res = await handleMcpRequest(req);
        if (res) writeFramedResponse(res, false);
      } catch (err) {
        writeFramedResponse(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: `Parse error: ${(err as Error).message}` },
          },
          false,
        );
      }
    }
  };

  let chain = Promise.resolve();
  process.stdin.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    chain = chain.then(() => processBuffer());
  });
}
