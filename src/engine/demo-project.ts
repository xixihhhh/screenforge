/**
 * Built-in 16-second Interactive SaaS / IDE Product Demo Project Generator.
 *
 * Delivers an immediate cinema-grade Screen Studio walkthrough on first launch:
 * - High-density realistic cursor path with subtle hand jitter (smoothed by spring physics!)
 * - Click hotspots & `⌘K`, `⇧⌘P`, `⌘↵` shortcut telemetry -> auto-zoom & keystroke HUD
 * - Synthetic speech PCM waveform with 2 deliberate dead-air pauses (`4.1s–5.4s`, `10.2s–11.7s`)
 * - 4 synchronized subtitle cues + Webcam PiP + Alpine Slate editorial stage.
 *
 * 100% deterministic & browser-safe — zero Node imports.
 */
import {
  type CaptionCue,
  type CursorEvent,
  type CursorTrack,
  defaultKeystrokeHudConfig,
  SCREENFORGE_SCHEMA_VERSION,
  type ScreenForgeProject,
  WALLPAPER_PRESETS,
} from "../types/project.js";
import { generateAutoZoom } from "./auto-zoom.js";
import { detectSilenceFromSamples, synthesizeDemoSpeechPcm } from "./silence-cut.js";

export const DEMO_PROJECT_ID = "demo-saas-walkthrough";
export const DEMO_DURATION_MS = 16000;

interface Waypoint {
  tMs: number;
  x: number;
  y: number;
}

function interpolateWaypoints(waypoints: readonly Waypoint[], durationMs: number, stepMs = 125): CursorEvent[] {
  const events: CursorEvent[] = [];
  for (let t = 0; t <= durationMs; t += stepMs) {
    let segIdx = 0;
    while (segIdx < waypoints.length - 2 && waypoints[segIdx + 1]!.tMs < t) {
      segIdx += 1;
    }
    const a = waypoints[segIdx]!;
    const b = waypoints[Math.min(waypoints.length - 1, segIdx + 1)]!;
    const span = Math.max(1, b.tMs - a.tMs);
    const u = Math.min(1, Math.max(0, (t - a.tMs) / span));
    // Smoothstep ease with subtle deterministic micro-jitter so spring smoothing shines
    const smooth = u * u * (3 - 2 * u);
    const jitterX = Math.sin(t * 0.037) * 0.0025;
    const jitterY = Math.cos(t * 0.051) * 0.0022;
    const x = Math.min(0.98, Math.max(0.02, a.x + (b.x - a.x) * smooth + jitterX));
    const y = Math.min(0.98, Math.max(0.02, a.y + (b.y - a.y) * smooth + jitterY));
    events.push({
      tMs: t,
      kind: "move",
      x: Math.round(x * 10000) / 10000,
      y: Math.round(y * 10000) / 10000,
    });
  }
  return events;
}

/**
 * Builds deterministic 16-second cursor/click/keystroke telemetry for the interactive SaaS demo.
 */
export function createDemoCursorTrack(durationMs = DEMO_DURATION_MS): CursorTrack {
  const s = durationMs / DEMO_DURATION_MS;
  const waypoints: Waypoint[] = [
    { tMs: 0, x: 0.22, y: 0.34 },
    { tMs: Math.round(1400 * s), x: 0.44, y: 0.28 },
    // Glide to Command Palette search bar (top-center)
    { tMs: Math.round(2300 * s), x: 0.49, y: 0.22 },
    { tMs: Math.round(3100 * s), x: 0.48, y: 0.32 },
    { tMs: Math.round(3900 * s), x: 0.51, y: 0.36 },
    // Pause #1 idle hover
    { tMs: Math.round(5200 * s), x: 0.52, y: 0.37 },
    // Move to Spring Physics Code Inspector (right-center panel)
    { tMs: Math.round(6200 * s), x: 0.72, y: 0.44 },
    { tMs: Math.round(7400 * s), x: 0.74, y: 0.52 },
    { tMs: Math.round(8800 * s), x: 0.69, y: 0.56 },
    { tMs: Math.round(9800 * s), x: 0.68, y: 0.56 },
    // Pause #2 idle hover
    { tMs: Math.round(11400 * s), x: 0.66, y: 0.54 },
    // Move to Export 4K Master button (top-right toolbar -> confirmation)
    { tMs: Math.round(12300 * s), x: 0.84, y: 0.16 },
    { tMs: Math.round(13400 * s), x: 0.82, y: 0.22 },
    { tMs: Math.round(14600 * s), x: 0.58, y: 0.46 },
    { tMs: Math.round(16000 * s), x: 0.5, y: 0.48 },
  ];

  const moveEvents = interpolateWaypoints(waypoints, durationMs, 125);

  const actionEvents: CursorEvent[] = [
    // Beat 1: Command Palette + Deploy Pipeline click
    {
      tMs: Math.round(2350 * s),
      kind: "keydown",
      x: 0.49,
      y: 0.22,
      key: "k",
      modifiers: ["Meta"],
      label: "Command Palette",
    },
    {
      tMs: Math.round(3050 * s),
      kind: "click",
      x: 0.48,
      y: 0.32,
      button: "left",
      label: "Select Edge Pipeline",
    },
    {
      tMs: Math.round(3450 * s),
      kind: "keydown",
      x: 0.49,
      y: 0.34,
      key: "Enter",
      modifiers: ["Meta"],
      label: "Confirm Pipeline",
    },
    // Beat 2: Spring Physics Inspector & Telemetry Drilldown
    {
      tMs: Math.round(6650 * s),
      kind: "keydown",
      x: 0.73,
      y: 0.47,
      key: "p",
      modifiers: ["Shift", "Meta"],
      label: "Inspect Physics",
    },
    {
      tMs: Math.round(7300 * s),
      kind: "click",
      x: 0.74,
      y: 0.52,
      button: "left",
      label: "Spring Curve Inspector",
    },
    {
      tMs: Math.round(8100 * s),
      kind: "scroll",
      x: 0.72,
      y: 0.54,
      deltaX: 0,
      deltaY: 180,
    },
    {
      tMs: Math.round(8650 * s),
      kind: "click",
      x: 0.69,
      y: 0.56,
      button: "left",
      label: "Enable Motion Blur",
    },
    // Beat 3: Export 4K 60fps Master CTA
    {
      tMs: Math.round(12400 * s),
      kind: "click",
      x: 0.84,
      y: 0.16,
      button: "left",
      label: "Export 4K Master",
    },
    {
      tMs: Math.round(13250 * s),
      kind: "click",
      x: 0.82,
      y: 0.22,
      button: "left",
      label: "Start 60fps Render",
    },
  ];

  const events = [...moveEvents, ...actionEvents].sort((a, b) => a.tMs - b.tMs);
  return {
    version: "1.0",
    sourceWidth: 1920,
    sourceHeight: 1080,
    durationMs,
    events,
  };
}

export interface CreateDemoProjectOptions {
  id?: string;
  name?: string;
  applySilenceCut?: boolean;
}

/**
 * Creates the complete built-in 16s Interactive SaaS/IDE Product Demo `.sforge.json`.
 */
export function createDemoProject(options: CreateDemoProjectOptions = {}): ScreenForgeProject {
  const durationMs = DEMO_DURATION_MS;
  const cursorTrack = createDemoCursorTrack(durationMs);
  const autoZoom = generateAutoZoom(cursorTrack, {
    minScale: 1.85,
    maxScale: 2.35,
    springPreset: "smooth",
  });

  // Ensure cinematic variety across the 3 showcase beats
  const presetCycle = ["snappy", "smooth", "cinematic"] as const;
  const zoomClips = autoZoom.zoomClips.map((z, idx) => ({
    ...z,
    springPreset: presetCycle[idx % presetCycle.length]!,
  }));

  const demoPcm = synthesizeDemoSpeechPcm(durationMs, 16000);
  const silenceAnalysis = detectSilenceFromSamples(demoPcm, 16000, {
    thresholdDb: -34,
    minSilenceMs: 450,
    paddingMs: 120,
    waveformBuckets: 160,
  });

  const captions: CaptionCue[] = [
    {
      id: "cap-1",
      startMs: 300,
      endMs: 3950,
      text: "Hit ⌘K to trigger Command Palette — ScreenForge locks on with 2nd-order spring physics.",
      speaker: "Narrator",
    },
    {
      id: "cap-2",
      startMs: 5550,
      endMs: 10050,
      text: "Every click and shortcut clusters into editable zoom beats with zero black-edge leaks.",
      speaker: "Narrator",
    },
    {
      id: "cap-3",
      startMs: 11850,
      endMs: 14600,
      text: "One-click Auto Silence Cut trims dead air before exporting 4K 60fps MP4 or FCPXML.",
      speaker: "Narrator",
    },
    {
      id: "cap-4",
      startMs: 14700,
      endMs: 15900,
      text: "100% local-first. Zero uploads. Ship cinema product demos in seconds.",
      speaker: "Narrator",
    },
  ];

  const now = "2026-01-01T00:00:00.000Z";
  const applyCuts = Boolean(options.applySilenceCut);
  const originalSegments = [
    {
      id: "seg-1",
      startMs: 0,
      endMs: durationMs,
      sourceInMs: 0,
      muted: false,
      speed: 1,
      label: "SaaS Launch Capture",
    },
  ];
  const videoSegments = applyCuts ? silenceAnalysis.videoSegments : originalSegments;

  return {
    schemaVersion: SCREENFORGE_SCHEMA_VERSION,
    id: options.id ?? DEMO_PROJECT_ID,
    name: options.name ?? "ScreenForge Launch Demo — Spring Auto-Zoom",
    description:
      "16-second interactive SaaS product demo with real cursor trajectory, ⌘K / ⇧⌘P keystroke HUD, 2 deliberate dead-air pauses, and 4K cinema stage framing.",
    createdAt: now,
    updatedAt: now,
    source: {
      width: 1920,
      height: 1080,
      fps: 60,
      durationMs,
      syntheticDemo: true,
    },
    stage: {
      aspectRatio: "16:9",
      paddingPct: 8,
      cornerRadius: 16,
      shadowStrength: 0.62,
      windowFrame: "macos-window",
      windowTitle: "DeployFlow Cloud — Production Release v2.4",
      windowUrl: "https://deployflow.dev/releases/v2.4",
      wallpaperPreset: "alpine-slate",
      backgroundHex: WALLPAPER_PRESETS["alpine-slate"].backgroundHex,
      motionBlurStrength: 0.4,
      tilt3dEnabled: true,
      tilt3dStrength: 0.55,
      keystrokeHud: defaultKeystrokeHudConfig(),
      cursorScale: 1.25,
      cursorVisible: true,
      clickRippleColor: "#FF4D2E",
    },
    videoSegments,
    zoomClips,
    webcam: {
      enabled: true,
      corner: "bottom-right",
      shape: "squircle",
      sizePct: 16,
      shrinkOnZoom: true,
      shrinkScale: 0.68,
      mirror: true,
      borderColor: "rgba(255, 255, 255, 0.24)",
      shadow: true,
    },
    keystrokes: autoZoom.keystrokes,
    audio: {
      sampleRate: 16000,
      waveformPeaks: silenceAnalysis.waveformPeaks,
      silenceRegions: silenceAnalysis.silenceRegions,
      captions,
      volume: 1.0,
      muted: false,
      silenceCutEnabled: applyCuts,
      ...(applyCuts ? { silenceCutSnapshot: originalSegments } : {}),
    },
    cursorTrack,
    metadata: {
      demo: true,
      deadAirPauses: silenceAnalysis.silenceRegions.length,
      potentialTimeSavedMs: silenceAnalysis.report.savedMs,
    },
  };
}
