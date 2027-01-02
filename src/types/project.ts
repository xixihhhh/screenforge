/**
 * ScreenForge core 5-track NLE project schema (`.sforge.json` v1.0).
 * 100% browser-safe — zero Node-only imports.
 */

import { safeCursorEvents } from "../engine/cursor-privacy.js";

export const SCREENFORGE_VERSION = "0.6.0";
export const SCREENFORGE_SCHEMA_VERSION = "1.0" as const;

export const DEFAULT_SPOTLIGHT_STRENGTH = 0.55;
export const DEFAULT_SPOTLIGHT_RADIUS = 0.24;
export const MIN_SPOTLIGHT_RADIUS = 0.08;
export const MAX_SPOTLIGHT_RADIUS = 0.55;

export type AspectRatio = "16:9" | "9:16" | "1:1" | "4:3";
export type SpringPreset = "snappy" | "smooth" | "cinematic" | "mechanical";
export type DeviceBezelStyle = "none" | "macos-window" | "browser-chrome" | "phone-frame";
export type WindowFrameStyle = DeviceBezelStyle | "macos" | "browser" | "phone" | "minimal";
export type WallpaperPresetId =
  | "alpine-slate"
  | "warm-paper"
  | "copper-studio"
  | "matte-obsidian"
  | "bauhaus-grid"
  | "mesh-sand"
  | "pure-white"
  | "nordic-mist"
  | "emerald-dusk"
  | "sunset-clay"
  | "solid-graphite"
  | "custom";

export const DEVICE_BEZEL_STYLES: readonly DeviceBezelStyle[] = [
  "none",
  "macos-window",
  "browser-chrome",
  "phone-frame",
];

const WINDOW_FRAME_ALIASES: Record<string, WindowFrameStyle> = {
  none: "none",
  frameless: "none",
  minimal: "minimal",
  macos: "macos",
  "macos-window": "macos-window",
  browser: "browser",
  "browser-chrome": "browser-chrome",
  phone: "phone",
  "phone-frame": "phone-frame",
};

/** Validates a device bezel or legacy window frame identifier. */
export function normalizeWindowFrame(
  raw: unknown,
  fallback: WindowFrameStyle = "macos-window",
): WindowFrameStyle {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string") {
    throw new Error("Choose none, macos-window, browser-chrome, or phone-frame for the device bezel.");
  }
  const normalized = WINDOW_FRAME_ALIASES[raw.trim().toLowerCase()];
  if (!normalized) {
    throw new Error(`Unknown device bezel '${raw}'. Choose none, macos-window, browser-chrome, or phone-frame.`);
  }
  return normalized;
}

/** Resolves both canonical DeviceBezelStyle names and legacy aliases to one renderer branch. */
export function resolveDeviceBezel(frame: WindowFrameStyle | undefined): DeviceBezelStyle | "minimal" {
  switch (frame) {
    case "macos":
    case "macos-window":
      return "macos-window";
    case "browser":
    case "browser-chrome":
      return "browser-chrome";
    case "phone":
    case "phone-frame":
      return "phone-frame";
    case "minimal":
      return "minimal";
    case "none":
    default:
      return "none";
  }
}
export type WebcamCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type WebcamShape = "circle" | "squircle" | "rounded";
export type KeystrokePosition = "bottom-center" | "bottom-left" | "bottom-right" | "top-center";
export type RenderPreset = "1080p" | "4k" | "webm" | "gif";
export type CursorEventKind = "move" | "click" | "scroll" | "keydown";
export type ModifierKey = "Meta" | "Ctrl" | "Alt" | "Shift";

export interface SpringPresetSpec {
  id: SpringPreset;
  label: string;
  description: string;
  stiffness: number;
  damping: number;
  mass: number;
}

export const SPRING_PRESETS: Record<SpringPreset, SpringPresetSpec> = {
  snappy: {
    id: "snappy",
    label: "Snappy",
    description: "Fast product-demo lock-on with crisp settle",
    stiffness: 320,
    damping: 32,
    mass: 1.0,
  },
  smooth: {
    id: "smooth",
    label: "Smooth",
    description: "Critically-damped cinema glide with zero overshoot",
    stiffness: 170,
    damping: 26,
    mass: 1.0,
  },
  cinematic: {
    id: "cinematic",
    label: "Cinematic",
    description: "Weighted slow dolly push for keynote reveals",
    stiffness: 95,
    damping: 20,
    mass: 1.15,
  },
  mechanical: {
    id: "mechanical",
    label: "Mechanical",
    description: "Tight technical camera tracking for dense IDE flows",
    stiffness: 460,
    damping: 42,
    mass: 0.9,
  },
};

export interface WallpaperPresetSpec {
  id: WallpaperPresetId;
  name: string;
  backgroundHex: string;
  secondaryHex: string;
  accentHex: string;
  angleDeg: number;
  pattern?: "none" | "grid" | "mesh" | "grain";
}

export const WALLPAPER_PRESETS: Record<WallpaperPresetId, WallpaperPresetSpec> = {
  "alpine-slate": {
    id: "alpine-slate",
    name: "Alpine Slate",
    backgroundHex: "#172030",
    secondaryHex: "#0B1018",
    accentHex: "#2F4563",
    angleDeg: 142,
    pattern: "grain",
  },
  "warm-paper": {
    id: "warm-paper",
    name: "Warm Paper",
    backgroundHex: "#F2ECE1",
    secondaryHex: "#DFD5C3",
    accentHex: "#C7B8A0",
    angleDeg: 155,
    pattern: "grain",
  },
  "copper-studio": {
    id: "copper-studio",
    name: "Copper Studio",
    backgroundHex: "#392218",
    secondaryHex: "#140D0A",
    accentHex: "#7A452B",
    angleDeg: 135,
    pattern: "mesh",
  },
  "matte-obsidian": {
    id: "matte-obsidian",
    name: "Matte Obsidian",
    backgroundHex: "#151820",
    secondaryHex: "#090B0E",
    accentHex: "#252A36",
    angleDeg: 180,
    pattern: "none",
  },
  "bauhaus-grid": {
    id: "bauhaus-grid",
    name: "Bauhaus Grid",
    backgroundHex: "#E8E4DC",
    secondaryHex: "#D8D2C6",
    accentHex: "#C5BEB0",
    angleDeg: 180,
    pattern: "grid",
  },
  "mesh-sand": {
    id: "mesh-sand",
    name: "Mesh Sand",
    backgroundHex: "#D9CFC0",
    secondaryHex: "#B5A793",
    accentHex: "#8E7E69",
    angleDeg: 128,
    pattern: "mesh",
  },
  "pure-white": {
    id: "pure-white",
    name: "Pure White",
    backgroundHex: "#FFFFFF",
    secondaryHex: "#F5F6F8",
    accentHex: "#E5E7EB",
    angleDeg: 180,
    pattern: "none",
  },
  "nordic-mist": {
    id: "nordic-mist",
    name: "Nordic Mist",
    backgroundHex: "#D8E4F0",
    secondaryHex: "#B7C9DF",
    accentHex: "#8EA9C9",
    angleDeg: 148,
    pattern: "grain",
  },
  "emerald-dusk": {
    id: "emerald-dusk",
    name: "Emerald Dusk",
    backgroundHex: "#132E2B",
    secondaryHex: "#081414",
    accentHex: "#225B53",
    angleDeg: 138,
    pattern: "mesh",
  },
  "sunset-clay": {
    id: "sunset-clay",
    name: "Sunset Clay",
    backgroundHex: "#B85D3E",
    secondaryHex: "#4D231B",
    accentHex: "#E0956B",
    angleDeg: 132,
    pattern: "mesh",
  },
  "solid-graphite": {
    id: "solid-graphite",
    name: "Solid Graphite",
    backgroundHex: "#181B22",
    secondaryHex: "#181B22",
    accentHex: "#181B22",
    angleDeg: 180,
    pattern: "none",
  },
  custom: {
    id: "custom",
    name: "Custom Backdrop",
    backgroundHex: "#151820",
    secondaryHex: "#0C0E12",
    accentHex: "#252A36",
    angleDeg: 145,
    pattern: "none",
  },
};

export interface VideoSegment {
  id: string;
  startMs: number;
  endMs: number;
  sourceInMs: number;
  muted: boolean;
  speed: number;
  label?: string;
}

export interface ZoomClip {
  id: string;
  startMs: number;
  endMs: number;
  /** Zoom magnification clamped to 1.1..3.5 */
  scale: number;
  /** Normalized horizontal focus coordinate 0..1 */
  focusX: number;
  /** Normalized vertical focus coordinate 0..1 */
  focusY: number;
  followCursor: boolean;
  springPreset: SpringPreset;
  label?: string;
  /** Optional per-clip click spotlight override */
  spotlight?: boolean;
  /** Optional per-clip spotlight vignette strength override in [0, 1] */
  spotlightStrength?: number;
  /** Optional per-clip spotlight highlight radius fraction override in [0.08, 0.55] */
  spotlightRadius?: number;
}

export interface WebcamPipClip {
  id: string;
  startMs: number;
  endMs: number;
  enabled: boolean;
  corner?: WebcamCorner;
  sizePct?: number;
}

export interface WebcamPipTrack {
  enabled: boolean;
  corner: WebcamCorner;
  shape: WebcamShape;
  /** Diameter / width as percentage of stage width (10..35) */
  sizePct: number;
  shrinkOnZoom: boolean;
  shrinkScale?: number;
  mirror?: boolean;
  borderColor?: string;
  shadow?: boolean;
  clips?: WebcamPipClip[];
}

export interface KeystrokeClip {
  id: string;
  startMs: number;
  endMs: number;
  keys: string[];
  label: string;
  position: KeystrokePosition;
  variant?: "shortcut" | "callout" | "click";
}

export interface SilenceRegion {
  id: string;
  startMs: number;
  endMs: number;
  avgDb: number;
  peakDb: number;
  enabled: boolean;
}

export interface CaptionCue {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
}

export interface AudioTrack {
  sourcePath?: string;
  sampleRate: number;
  waveformPeaks: number[];
  silenceRegions: SilenceRegion[];
  captions: CaptionCue[];
  volume: number;
  muted: boolean;
  silenceCutEnabled: boolean;
  /** Timeline before applying source-time silence ranges, persisted with the edit. */
  silenceCutSnapshot?: VideoSegment[];
}

export interface KeystrokeHudConfig {
  enabled: boolean;
  position: KeystrokePosition;
  /** Default display duration for shortcut HUD capsules in milliseconds (450..4000) */
  displayMs: number;
  /** Smooth fade-in and fade-out envelope duration in milliseconds (60..400) */
  fadeMs: number;
}

export interface SpotlightConfig {
  enabled: boolean;
  /** Soft-edge vignette dimming intensity around active click focus in [0, 1] */
  strength: number;
  /** Luminous highlight circle radius as fraction of stage content min-dimension in [0.08, 0.55] */
  radius: number;
}

export interface StageStyle {
  aspectRatio: AspectRatio;
  paddingPct: number;
  cornerRadius: number;
  shadowStrength: number;
  windowFrame: WindowFrameStyle;
  windowTitle?: string;
  windowUrl?: string;
  wallpaperPreset: WallpaperPresetId;
  customWallpaperUrl?: string;
  backgroundHex?: string;
  motionBlurStrength: number;
  /** Enable velocity-driven subtle 3D perspective tilt & specular edge highlight */
  tilt3dEnabled?: boolean;
  /** 3D perspective tilt intensity in [0, 1] */
  tilt3dStrength?: number;
  /** Enable Smart Click Spotlight vignette when zooming onto click hotspots */
  spotlightEnabled?: boolean;
  /** Smart Click Spotlight vignette strength in [0, 1] */
  spotlightStrength?: number;
  /** Smart Click Spotlight highlight circle radius fraction in [0.08, 0.55] */
  spotlightRadius?: number;
  /** Keystroke HUD overlay visibility, placement & timing envelope */
  keystrokeHud?: KeystrokeHudConfig;
  cursorScale: number;
  cursorVisible: boolean;
  clickRippleColor: string;
}

export interface StudioPresentationPatch {
  bezel?: WindowFrameStyle;
  windowFrame?: WindowFrameStyle;
  windowTitle?: string;
  windowUrl?: string;
  wallpaperPreset?: WallpaperPresetId;
  backgroundHex?: string;
  paddingPct?: number;
  cornerRadius?: number;
  shadowStrength?: number;
  tilt3dEnabled?: boolean;
  tilt3dStrength?: number;
  spotlightEnabled?: boolean;
  spotlightStrength?: number;
  spotlightRadius?: number;
  keystrokeEnabled?: boolean;
  keystrokePosition?: KeystrokePosition;
  keystrokeDisplayMs?: number;
  keystrokeFadeMs?: number;
}

export interface CursorEvent {
  tMs: number;
  kind: CursorEventKind;
  /** Normalized X 0..1 */
  x?: number;
  /** Normalized Y 0..1 */
  y?: number;
  button?: "left" | "right" | "middle";
  deltaX?: number;
  deltaY?: number;
  key?: string;
  modifiers?: ModifierKey[];
  label?: string;
}

export interface CursorTrack {
  version: "1.0";
  sourceWidth: number;
  sourceHeight: number;
  durationMs: number;
  events: CursorEvent[];
}

export interface MediaProbeInfo {
  hasVideo: boolean;
  hasAudio: boolean;
  width: number;
  height: number;
  durationSec: number;
  fps: number;
  formatName: string;
  videoCodec?: string;
  audioTracks: Array<{ codec: string; channels: number; sampleRate: number }>;
}

export type MediaKind = "video" | "webcam" | "audio";

export interface MediaAsset {
  assetId: string;
  sha256: string;
  sizeBytes: number;
  path: string;
  mimeType: string;
  probe: MediaProbeInfo;
}

export interface MediaSourceRef {
  assetId?: string;
  webcamAssetId?: string;
  audioAssetId?: string;
  assets?: Partial<Record<MediaKind, MediaAsset>>;
  videoPath?: string;
  webcamPath?: string;
  audioPath?: string;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  syntheticDemo?: boolean;
}

/** Fractions of the uncropped video frame, before spring zoom or motion blur.
 * Times refer to the source in milliseconds, with an exclusive end. Omitted
 * times cover the whole recording. Colors must be completely opaque. */
export interface RedactionMask {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  startMs?: number;
  endMs?: number;
  color?: string;
  /** Extra opaque pixels on each edge, measured before scaling. */
  paddingPx?: number;
}

export function validateRedactionMasks(raw: unknown): asserts raw is RedactionMask[] | undefined {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) throw new Error("Source masks must be a list.");
  const ids = new Set<string>();
  for (const [index, mask] of raw.entries()) {
    const label = `Source mask ${index + 1}`;
    if (!mask || typeof mask.id !== "string" || !mask.id.trim() || ids.has(mask.id)) {
      throw new Error(`${label} needs a unique ID.`);
    }
    ids.add(mask.id);
    const { x, y, width, height, startMs = 0, endMs, color } = mask;
    if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
        x + width > 1 + 1e-12 || y + height > 1 + 1e-12 || x >= 1 || y >= 1) {
      throw new Error(`${label} must cover a nonempty rectangle inside the source video.`);
    }
    if (!Number.isFinite(startMs) || startMs < 0 || (endMs !== undefined && (!Number.isFinite(endMs) || endMs <= startMs))) {
      throw new Error(`${label} needs a valid source time range.`);
    }
    if (mask.paddingPx !== undefined && (!Number.isSafeInteger(mask.paddingPx) || mask.paddingPx < 0 || mask.paddingPx > 32768)) {
      throw new Error(`${label} needs a whole-pixel margin from 0 to 32768.`);
    }
    if (color !== undefined && (typeof color !== "string" || !/^#[a-f0-9]{6}$/i.test(color))) {
      throw new Error(`${label} needs an opaque six-digit hex color.`);
    }
  }
}

export interface ScreenForgeProject {
  schemaVersion: typeof SCREENFORGE_SCHEMA_VERSION;
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  source: MediaSourceRef;
  redactionMasks?: RedactionMask[];
  stage: StageStyle;
  videoSegments: VideoSegment[];
  zoomClips: ZoomClip[];
  webcam: WebcamPipTrack;
  keystrokes: KeystrokeClip[];
  audio: AudioTrack;
  cursorTrack: CursorTrack;
  metadata?: Record<string, unknown>;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description?: string;
  schemaVersion: string;
  durationMs: number;
  zoomCount: number;
  segmentCount: number;
  aspectRatio: AspectRatio;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectValidationResult {
  valid: boolean;
  errors: string[];
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function resolveOutputDimensions(
  aspectRatio: AspectRatio,
  preset: RenderPreset = "1080p",
): { width: number; height: number } {
  const base1080: Record<AspectRatio, { width: number; height: number }> = {
    "16:9": { width: 1920, height: 1080 },
    "9:16": { width: 1080, height: 1920 },
    "1:1": { width: 1080, height: 1080 },
    "4:3": { width: 1440, height: 1080 },
  };
  const dim = base1080[aspectRatio] ?? base1080["16:9"];
  if (preset === "4k") {
    return { width: dim.width * 2, height: dim.height * 2 };
  }
  if (preset === "gif") {
    // Keep GIF width crisp (max 960px) and even for encoder compatibility
    const scale = Math.min(1, 960 / Math.max(dim.width, dim.height));
    const w = Math.max(2, Math.round((dim.width * scale) / 2) * 2);
    const h = Math.max(2, Math.round((dim.height * scale) / 2) * 2);
    return { width: w, height: h };
  }
  return dim;
}

export function defaultKeystrokeHudConfig(): KeystrokeHudConfig {
  return {
    enabled: true,
    position: "bottom-center",
    displayMs: 1250,
    fadeMs: 180,
  };
}

export function defaultSpotlightConfig(): SpotlightConfig {
  return {
    enabled: true,
    strength: DEFAULT_SPOTLIGHT_STRENGTH,
    radius: DEFAULT_SPOTLIGHT_RADIUS,
  };
}

export function resolveSpotlightConfig(stage: Partial<StageStyle> | undefined): SpotlightConfig {
  const defaults = defaultSpotlightConfig();
  return {
    enabled: stage?.spotlightEnabled ?? defaults.enabled,
    strength: clamp(stage?.spotlightStrength ?? defaults.strength, 0, 1),
    radius: clamp(stage?.spotlightRadius ?? defaults.radius, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS),
  };
}

export function defaultStageStyle(): StageStyle {
  return {
    aspectRatio: "16:9",
    paddingPct: 8,
    cornerRadius: 16,
    shadowStrength: 0.55,
    windowFrame: "macos-window",
    windowTitle: "ScreenForge Studio — Product Walkthrough",
    windowUrl: "https://app.screenforge.dev/walkthrough",
    wallpaperPreset: "alpine-slate",
    backgroundHex: WALLPAPER_PRESETS["alpine-slate"].backgroundHex,
    motionBlurStrength: 0.35,
    tilt3dEnabled: true,
    tilt3dStrength: 0.45,
    spotlightEnabled: true,
    spotlightStrength: DEFAULT_SPOTLIGHT_STRENGTH,
    spotlightRadius: DEFAULT_SPOTLIGHT_RADIUS,
    keystrokeHud: defaultKeystrokeHudConfig(),
    cursorScale: 1.25,
    cursorVisible: true,
    clickRippleColor: "#FF4D2E",
  };
}

export function defaultWebcamTrack(): WebcamPipTrack {
  return {
    enabled: true,
    corner: "bottom-right",
    shape: "squircle",
    sizePct: 16,
    shrinkOnZoom: true,
    shrinkScale: 0.68,
    mirror: true,
    borderColor: "rgba(255, 255, 255, 0.22)",
    shadow: true,
  };
}

export function validateProject(raw: unknown): ProjectValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, errors: ["Project must be a JSON object."] };
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) {
    errors.push("Project 'id' must be a non-empty string.");
  }
  if (typeof obj.name !== "string" || obj.name.trim().length === 0) {
    errors.push("Project 'name' must be a non-empty string.");
  }
  if (!obj.source || typeof obj.source !== "object") {
    errors.push("Project 'source' object is required.");
  } else {
    const src = obj.source as Record<string, unknown>;
    if (typeof src.durationMs !== "number" || src.durationMs <= 0) {
      errors.push("Project 'source.durationMs' must be a positive number.");
    }
    if (typeof src.width !== "number" || src.width <= 0) {
      errors.push("Project 'source.width' must be a positive number.");
    }
    if (typeof src.height !== "number" || src.height <= 0) {
      errors.push("Project 'source.height' must be a positive number.");
    }
  }
  if (!Array.isArray(obj.videoSegments) || obj.videoSegments.length === 0) {
    errors.push("Project 'videoSegments' must be a non-empty array.");
  } else {
    for (let i = 0; i < obj.videoSegments.length; i++) {
      const seg = obj.videoSegments[i] as Record<string, unknown>;
      if (!seg || typeof seg.startMs !== "number" || typeof seg.endMs !== "number" || seg.endMs <= seg.startMs) {
        errors.push(`videoSegments[${i}] must have valid startMs < endMs.`);
      }
      if (typeof seg?.speed !== "number" || seg.speed <= 0 || seg.speed > 8) {
        errors.push(`videoSegments[${i}].speed must be in (0, 8].`);
      }
    }
  }
  if (!Array.isArray(obj.zoomClips)) {
    errors.push("Project 'zoomClips' must be an array.");
  } else {
    for (let i = 0; i < obj.zoomClips.length; i++) {
      const z = obj.zoomClips[i] as Record<string, unknown>;
      if (!z || typeof z.startMs !== "number" || typeof z.endMs !== "number" || z.endMs <= z.startMs) {
        errors.push(`zoomClips[${i}] must have startMs < endMs.`);
      }
      if (typeof z?.scale !== "number" || z.scale < 1.1 || z.scale > 3.5) {
        errors.push(`zoomClips[${i}].scale must be within [1.1, 3.5].`);
      }
    }
  }
  try { validateRedactionMasks(obj.redactionMasks); }
  catch (error) { errors.push((error as Error).message); }
  if (!obj.stage || typeof obj.stage !== "object") {
    errors.push("Project 'stage' styling object is required.");
  }
  if (!obj.webcam || typeof obj.webcam !== "object") {
    errors.push("Project 'webcam' PiP configuration is required.");
  }
  if (!obj.audio || typeof obj.audio !== "object") {
    errors.push("Project 'audio' track is required.");
  }
  if (!Array.isArray(obj.keystrokes)) {
    errors.push("Project 'keystrokes' must be an array.");
  }
  return { valid: errors.length === 0, errors };
}

export function normalizeProject(input: Partial<ScreenForgeProject>): ScreenForgeProject {
  // A malformed mask cannot be silently dropped during an import or export.
  validateRedactionMasks(input.redactionMasks);
  const now = new Date().toISOString();
  const durationMs = Math.max(1, Math.round(input.source?.durationMs ?? 16000));
  const width = Math.max(1, Math.round(input.source?.width ?? 1920));
  const height = Math.max(1, Math.round(input.source?.height ?? 1080));
  const fps = input.source?.fps && input.source.fps > 0 ? input.source.fps : 60;

  const stageDefaults = defaultStageStyle();
  const hudDefaults = defaultKeystrokeHudConfig();
  const rawHud = input.stage?.keystrokeHud;
  const validHudPos = (pos: unknown): KeystrokePosition =>
    pos === "bottom-left" || pos === "bottom-center" || pos === "bottom-right" || pos === "top-center"
      ? pos
      : hudDefaults.position;
  const wallpaperPreset: WallpaperPresetId =
    input.stage?.wallpaperPreset && input.stage.wallpaperPreset in WALLPAPER_PRESETS
      ? input.stage.wallpaperPreset
      : stageDefaults.wallpaperPreset;
  const stage: StageStyle = {
    ...stageDefaults,
    ...input.stage,
    windowFrame: input.stage?.windowFrame
      ? normalizeWindowFrame(input.stage.windowFrame, stageDefaults.windowFrame)
      : stageDefaults.windowFrame,
    wallpaperPreset,
    paddingPct: clamp(input.stage?.paddingPct ?? stageDefaults.paddingPct, 0, 24),
    cornerRadius: clamp(input.stage?.cornerRadius ?? stageDefaults.cornerRadius, 0, 48),
    shadowStrength: clamp(input.stage?.shadowStrength ?? stageDefaults.shadowStrength, 0, 1),
    motionBlurStrength: clamp(input.stage?.motionBlurStrength ?? stageDefaults.motionBlurStrength, 0, 1),
    tilt3dEnabled: input.stage?.tilt3dEnabled ?? stageDefaults.tilt3dEnabled,
    tilt3dStrength: clamp(input.stage?.tilt3dStrength ?? stageDefaults.tilt3dStrength ?? 0.45, 0, 1),
    spotlightEnabled: input.stage?.spotlightEnabled ?? stageDefaults.spotlightEnabled,
    spotlightStrength: clamp(
      input.stage?.spotlightStrength ?? stageDefaults.spotlightStrength ?? DEFAULT_SPOTLIGHT_STRENGTH,
      0,
      1,
    ),
    spotlightRadius: clamp(
      input.stage?.spotlightRadius ?? stageDefaults.spotlightRadius ?? DEFAULT_SPOTLIGHT_RADIUS,
      MIN_SPOTLIGHT_RADIUS,
      MAX_SPOTLIGHT_RADIUS,
    ),
    keystrokeHud: {
      enabled: rawHud?.enabled ?? hudDefaults.enabled,
      position: validHudPos(rawHud?.position),
      displayMs: Math.round(clamp(rawHud?.displayMs ?? hudDefaults.displayMs, 450, 4000)),
      fadeMs: Math.round(clamp(rawHud?.fadeMs ?? hudDefaults.fadeMs, 60, 400)),
    },
    cursorScale: clamp(input.stage?.cursorScale ?? stageDefaults.cursorScale, 0.5, 3.0),
  };

  const webcamDefaults = defaultWebcamTrack();
  const webcam: WebcamPipTrack = {
    ...webcamDefaults,
    ...input.webcam,
    sizePct: clamp(input.webcam?.sizePct ?? webcamDefaults.sizePct, 8, 35),
    shrinkScale: clamp(input.webcam?.shrinkScale ?? 0.68, 0.4, 1.0),
  };

  const rawSegments =
    input.videoSegments && input.videoSegments.length > 0
      ? input.videoSegments
      : [
          {
            id: "seg-1",
            startMs: 0,
            endMs: durationMs,
            sourceInMs: 0,
            muted: false,
            speed: 1,
            label: "Main Capture",
          },
        ];

  const videoSegments: VideoSegment[] = rawSegments
    .filter((s) => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs > s.startMs)
    .map((s, idx) => ({
      id: s.id || `seg-${idx + 1}`,
      startMs: Math.max(0, Math.round(s.startMs)),
      endMs: Math.max(1, Math.round(s.endMs)),
      sourceInMs: Math.max(0, Math.round(s.sourceInMs ?? 0)),
      muted: Boolean(s.muted),
      speed: clamp(s.speed ?? 1, 0.25, 8),
      ...(s.label ? { label: s.label } : {}),
    }))
    .sort((a, b) => a.startMs - b.startMs);

  const zoomClips: ZoomClip[] = (input.zoomClips ?? [])
    .filter((z) => Number.isFinite(z.startMs) && Number.isFinite(z.endMs) && z.endMs > z.startMs)
    .map((z, idx) => ({
      id: z.id || `zoom-${idx + 1}`,
      startMs: Math.max(0, Math.round(z.startMs)),
      endMs: Math.max(50, Math.round(z.endMs)),
      scale: clamp(z.scale ?? 1.8, 1.1, 3.5),
      focusX: clamp(z.focusX ?? 0.5, 0, 1),
      focusY: clamp(z.focusY ?? 0.5, 0, 1),
      followCursor: z.followCursor ?? true,
      springPreset: z.springPreset in SPRING_PRESETS ? z.springPreset : "smooth",
      ...(z.label ? { label: z.label } : {}),
      ...(z.spotlight !== undefined ? { spotlight: Boolean(z.spotlight) } : {}),
      ...(typeof z.spotlightStrength === "number" && Number.isFinite(z.spotlightStrength)
        ? { spotlightStrength: clamp(z.spotlightStrength, 0, 1) }
        : {}),
      ...(typeof z.spotlightRadius === "number" && Number.isFinite(z.spotlightRadius)
        ? { spotlightRadius: clamp(z.spotlightRadius, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS) }
        : {}),
    }))
    .sort((a, b) => a.startMs - b.startMs);

  const keystrokes: KeystrokeClip[] = (input.keystrokes ?? [])
    .filter((k) => Number.isFinite(k.startMs) && Number.isFinite(k.endMs) && k.endMs > k.startMs)
    .map((k, idx) => ({
      id: k.id || `key-${idx + 1}`,
      startMs: Math.max(0, Math.round(k.startMs)),
      endMs: Math.max(100, Math.round(k.endMs)),
      keys: Array.isArray(k.keys) ? k.keys.map(String) : [],
      label: String(k.label ?? ""),
      position: k.position ?? "bottom-center",
      variant: k.variant ?? "shortcut",
    }))
    .sort((a, b) => a.startMs - b.startMs);

  const audio: AudioTrack = {
    sourcePath: input.audio?.sourcePath,
    sampleRate: input.audio?.sampleRate ?? 48000,
    waveformPeaks: Array.isArray(input.audio?.waveformPeaks)
      ? input.audio.waveformPeaks.map((v) => clamp(v, 0, 1))
      : [],
    silenceRegions: Array.isArray(input.audio?.silenceRegions)
      ? input.audio.silenceRegions
          .filter((r) => r.endMs > r.startMs)
          .map((r, idx) => ({
            id: r.id || `sil-${idx + 1}`,
            startMs: Math.max(0, Math.round(r.startMs)),
            endMs: Math.max(1, Math.round(r.endMs)),
            avgDb: Number.isFinite(r.avgDb) ? r.avgDb : -52,
            peakDb: Number.isFinite(r.peakDb) ? r.peakDb : -42,
            enabled: r.enabled ?? true,
          }))
      : [],
    captions: Array.isArray(input.audio?.captions)
      ? input.audio.captions
          .filter((c) => c.endMs > c.startMs)
          .map((c, idx) => ({
            id: c.id || `cap-${idx + 1}`,
            startMs: Math.max(0, Math.round(c.startMs)),
            endMs: Math.max(1, Math.round(c.endMs)),
            text: String(c.text ?? ""),
            ...(c.speaker ? { speaker: c.speaker } : {}),
          }))
      : [],
    volume: clamp(input.audio?.volume ?? 1, 0, 2),
    muted: Boolean(input.audio?.muted),
    silenceCutEnabled: Boolean(input.audio?.silenceCutEnabled),
    ...(input.audio?.silenceCutEnabled && Array.isArray(input.audio.silenceCutSnapshot)
      ? { silenceCutSnapshot: input.audio.silenceCutSnapshot.map((segment) => ({ ...segment })) }
      : {}),
  };

  const reportedMs = input.cursorTrack?.durationMs;
  const trackMs = reportedMs !== undefined && Number.isFinite(reportedMs) && reportedMs >= 0
    ? Math.min(durationMs, reportedMs) : durationMs;
  const cursorTrack: CursorTrack = {
    version: "1.0",
    sourceWidth: input.cursorTrack?.sourceWidth ?? width,
    sourceHeight: input.cursorTrack?.sourceHeight ?? height,
    durationMs: trackMs,
    events: Array.isArray(input.cursorTrack?.events)
      ? safeCursorEvents(input.cursorTrack.events, trackMs)
      : [],
  };

  return {
    schemaVersion: SCREENFORGE_SCHEMA_VERSION,
    id: input.id?.trim() || `proj-${Date.now().toString(36)}`,
    name: input.name?.trim() || "Untitled ScreenForge Demo",
    ...(input.description ? { description: input.description } : {}),
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? now,
    source: {
      ...input.source,
      width,
      height,
      fps,
      durationMs,
    },
    stage,
    redactionMasks: (input.redactionMasks ?? []).map(({ id, x, y, width, height, startMs, endMs, color, paddingPx }) => ({
      id, x, y, width, height, startMs, endMs, color, paddingPx,
    })),
    videoSegments,
    zoomClips,
    webcam,
    keystrokes,
    audio,
    cursorTrack,
    ...(input.metadata ? { metadata: input.metadata } : {}),
  };
}

/**
 * Applies validated Studio presentation settings (Device Bezels, wallpapers, velocity-driven
 * 3D tilt, and Keystroke HUD placement/duration) consistently across Web Studio, CLI & MCP.
 */
export function applyStudioPresentation(
  project: ScreenForgeProject,
  patch: StudioPresentationPatch,
): ScreenForgeProject {
  const currentHud = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();
  const requestedBezel = patch.bezel ?? patch.windowFrame;
  const nextWindowFrame = requestedBezel !== undefined
    ? normalizeWindowFrame(requestedBezel, project.stage.windowFrame)
    : project.stage.windowFrame;

  let nextWallpaper = project.stage.wallpaperPreset;
  let nextBgHex = project.stage.backgroundHex;
  if (patch.wallpaperPreset !== undefined) {
    if (!(patch.wallpaperPreset in WALLPAPER_PRESETS)) {
      throw new Error(`Unknown wallpaper preset '${patch.wallpaperPreset}'.`);
    }
    nextWallpaper = patch.wallpaperPreset;
    nextBgHex = WALLPAPER_PRESETS[nextWallpaper].backgroundHex;
  }
  if (patch.backgroundHex !== undefined) {
    if (typeof patch.backgroundHex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(patch.backgroundHex.trim())) {
      throw new Error("backgroundHex must be a six-digit hex color like #172030.");
    }
    nextBgHex = patch.backgroundHex.trim().toUpperCase();
  }

  let nextHudPosition = currentHud.position;
  if (patch.keystrokePosition !== undefined) {
    if (
      patch.keystrokePosition !== "bottom-left" &&
      patch.keystrokePosition !== "bottom-center" &&
      patch.keystrokePosition !== "bottom-right" &&
      patch.keystrokePosition !== "top-center"
    ) {
      throw new Error("Choose bottom-left, bottom-center, bottom-right, or top-center for keystrokePosition.");
    }
    nextHudPosition = patch.keystrokePosition;
  }

  const nextDisplayMs =
    patch.keystrokeDisplayMs !== undefined
      ? Math.round(clamp(patch.keystrokeDisplayMs, 450, 4000))
      : currentHud.displayMs;
  const nextFadeMs =
    patch.keystrokeFadeMs !== undefined
      ? Math.round(clamp(patch.keystrokeFadeMs, 60, 400))
      : currentHud.fadeMs;

  const nextStage: StageStyle = {
    ...project.stage,
    windowFrame: nextWindowFrame,
    ...(patch.windowTitle !== undefined ? { windowTitle: patch.windowTitle } : {}),
    ...(patch.windowUrl !== undefined ? { windowUrl: patch.windowUrl } : {}),
    wallpaperPreset: nextWallpaper,
    backgroundHex: nextBgHex,
    ...(patch.paddingPct !== undefined ? { paddingPct: clamp(patch.paddingPct, 0, 24) } : {}),
    ...(patch.cornerRadius !== undefined ? { cornerRadius: clamp(patch.cornerRadius, 0, 48) } : {}),
    ...(patch.shadowStrength !== undefined ? { shadowStrength: clamp(patch.shadowStrength, 0, 1) } : {}),
    ...(patch.tilt3dEnabled !== undefined ? { tilt3dEnabled: Boolean(patch.tilt3dEnabled) } : {}),
    ...(patch.tilt3dStrength !== undefined ? { tilt3dStrength: clamp(patch.tilt3dStrength, 0, 1) } : {}),
    ...(patch.spotlightEnabled !== undefined ? { spotlightEnabled: Boolean(patch.spotlightEnabled) } : {}),
    ...(patch.spotlightStrength !== undefined ? { spotlightStrength: clamp(patch.spotlightStrength, 0, 1) } : {}),
    ...(patch.spotlightRadius !== undefined
      ? { spotlightRadius: clamp(patch.spotlightRadius, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS) }
      : {}),
    keystrokeHud: {
      enabled: patch.keystrokeEnabled ?? currentHud.enabled,
      position: nextHudPosition,
      displayMs: nextDisplayMs,
      fadeMs: nextFadeMs,
    },
  };

  let nextKeystrokes = project.keystrokes;
  if (patch.keystrokePosition !== undefined || patch.keystrokeDisplayMs !== undefined) {
    const maxMs = Math.max(500, project.source.durationMs);
    const updated: KeystrokeClip[] = [];
    const sorted = [...project.keystrokes].sort((a, b) => a.startMs - b.startMs);
    for (const clip of sorted) {
      const startMs = clamp(Math.round(clip.startMs), 0, Math.max(0, maxMs - 200));
      const endMs =
        patch.keystrokeDisplayMs !== undefined
          ? clamp(startMs + nextDisplayMs, startMs + 200, maxMs)
          : clip.endMs;
      const prev = updated[updated.length - 1];
      if (prev && startMs < prev.endMs) {
        prev.endMs = Math.max(prev.startMs + 200, startMs - 40);
      }
      updated.push({
        ...clip,
        startMs,
        endMs,
        position: patch.keystrokePosition ?? clip.position,
      });
    }
    nextKeystrokes = updated;
  }

  return normalizeProject({
    ...project,
    stage: nextStage,
    keystrokes: nextKeystrokes,
    updatedAt: new Date().toISOString(),
  });
}
