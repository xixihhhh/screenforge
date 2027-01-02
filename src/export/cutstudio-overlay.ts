/**
 * CutStudio V2 Overlay Track Package Exporter (`cutstudio.overlay.v1`).
 *
 * Exports ScreenForge's complete visual overlay package — Device Bezel styling,
 * velocity-driven 3D perspective tilt parameters, Smart Click Spotlight vignette
 * configuration, timestamped click-focus beats, and smooth Keystroke HUD metadata —
 * directly mountable on CutStudio's V2 overlay lane.
 *
 * 100% browser-safe — zero Node imports.
 */
import { extractSpotlightBeats } from "../engine/auto-zoom.js";
import {
  MAX_TILT_PITCH_DEG,
  MAX_TILT_YAW_DEG,
  evaluateCameraTimeline,
} from "../engine/spring-camera.js";
import { getTimelineDurationMs, mapSourceToTimelineMs } from "../engine/timeline.js";
import {
  type AspectRatio,
  type DeviceBezelStyle,
  type KeystrokePosition,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
  type SpringPreset,
  type WallpaperPresetId,
  type WebcamCorner,
  type WebcamShape,
  type WindowFrameStyle,
  clamp,
  defaultKeystrokeHudConfig,
  resolveDeviceBezel,
  resolveSpotlightConfig,
} from "../types/project.js";

export const CUTSTUDIO_OVERLAY_SCHEMA = "cutstudio.overlay.v1" as const;

export interface CutStudioOverlayExportOptions {
  /** Override output frame rate (defaults to project.source.fps) */
  fps?: number;
  /** Override target CutStudio track ID (defaults to "v2-screenforge-overlay") */
  trackId?: string;
}

export interface CutStudioClickFocusPoint {
  id: string;
  timeMs: number;
  timelineMs: number;
  frame: number;
  timecode: string;
  focusX: number;
  focusY: number;
  zoomClipId: string | null;
  scale: number;
  springPreset: SpringPreset;
  spotlightStrength: number;
  spotlightRadius: number;
  trigger: "click" | "zoom";
  label: string;
}

export interface CutStudioKeystrokeHudEvent {
  id: string;
  startMs: number;
  endMs: number;
  timelineStartMs: number;
  timelineEndMs: number;
  startFrame: number;
  durationFrames: number;
  keys: string[];
  label: string;
  position: KeystrokePosition;
  variant: "shortcut" | "callout" | "click";
  fadeMs: number;
}

export interface CutStudioV2Clip {
  id: string;
  name: string;
  nameZh: string;
  startMs: number;
  endMs: number;
  startFrame: number;
  durationFrames: number;
  engine: "screenforge";
  overlayType: "spring-zoom" | "keystroke-hud";
  zoomFactor?: number;
  focusX?: number;
  focusY?: number;
  springPreset?: SpringPreset;
  bezel?: DeviceBezelStyle | "minimal";
  tilt3d?: {
    enabled: boolean;
    strength: number;
  };
  spotlight?: {
    enabled: boolean;
    strength: number;
    radius: number;
  };
  keys?: string[];
  position?: KeystrokePosition;
}

export interface CutStudioOverlayPackageV1 {
  schema: typeof CUTSTUDIO_OVERLAY_SCHEMA;
  schemaVersion: "1.0";
  sourceTool: "screenforge";
  sourceVersion: string;
  generatedAt: string;
  project: {
    id: string;
    name: string;
    fps: number;
    width: number;
    height: number;
    aspectRatio: AspectRatio;
    durationMs: number;
    totalFrames: number;
    sourceUri: string;
  };
  targetTrack: {
    id: string;
    kind: "overlay";
    lane: "V2";
    engine: "screenforge";
  };
  presentation: {
    deviceBezel: {
      style: DeviceBezelStyle | "minimal";
      rawStyle: WindowFrameStyle;
      windowTitle: string;
      windowUrl: string;
      cornerRadius: number;
      paddingPct: number;
      shadowStrength: number;
      wallpaperPreset: WallpaperPresetId;
      backgroundHex?: string;
    };
    tilt3d: {
      enabled: boolean;
      strength: number;
      maxPitchDeg: number;
      maxYawDeg: number;
      peakPitchDeg: number;
      peakYawDeg: number;
    };
    spotlight: {
      enabled: boolean;
      strength: number;
      radius: number;
    };
    keystrokeHud: {
      enabled: boolean;
      position: KeystrokePosition;
      displayMs: number;
      fadeMs: number;
    };
    webcamPip: {
      enabled: boolean;
      corner: WebcamCorner;
      shape: WebcamShape;
      sizePct: number;
      shrinkOnZoom: boolean;
    };
  };
  clickFocusPoints: CutStudioClickFocusPoint[];
  keystrokeHudEvents: CutStudioKeystrokeHudEvent[];
  v2Clips: CutStudioV2Clip[];
  timelineSummary: {
    zoomClipCount: number;
    clickFocusCount: number;
    keystrokeCount: number;
    v2ClipCount: number;
    durationMs: number;
    totalFrames: number;
  };
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function msToFrame(ms: number, fps: number): number {
  return Math.max(0, Math.round((Math.max(0, ms) / 1000) * fps));
}

function formatSmpteTimecode(ms: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps));
  const totalFrames = msToFrame(ms, safeFps);
  const ff = totalFrames % safeFps;
  const totalSecs = Math.floor(totalFrames / safeFps);
  const ss = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mm = totalMins % 60;
  const hh = Math.floor(totalMins / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/**
 * Compiles a ScreenForge project into a deterministic `cutstudio.overlay.v1` JSON package
 * ready to attach onto CutStudio's V2 overlay lane.
 */
export function exportCutStudioOverlay(
  project: ScreenForgeProject,
  options: CutStudioOverlayExportOptions = {},
): CutStudioOverlayPackageV1 {
  const fps = clamp(Math.round(options.fps ?? project.source.fps ?? 60), 1, 120);
  const durationMs = Math.max(100, Math.round(getTimelineDurationMs(project)));
  const totalFrames = Math.max(1, msToFrame(durationMs, fps));
  const trackId = options.trackId?.trim() || "v2-screenforge-overlay";

  const bezelStyle = resolveDeviceBezel(project.stage.windowFrame);
  const tiltEnabled = project.stage.tilt3dEnabled !== false;
  const tiltStrength = round3(clamp(project.stage.tilt3dStrength ?? 0.45, 0, 1));
  const spotlightCfg = resolveSpotlightConfig(project.stage);
  const hudCfg = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();

  // Sample camera physics at modest fps (up to 30) to record deterministic peak 3D tilt angles
  const sampleFps = Math.min(30, fps);
  const simFrames = evaluateCameraTimeline(project, sampleFps);
  let peakPitchDeg = 0;
  let peakYawDeg = 0;
  for (const f of simFrames) {
    peakPitchDeg = Math.max(peakPitchDeg, Math.abs(f.tilt3d.pitchDeg));
    peakYawDeg = Math.max(peakYawDeg, Math.abs(f.tilt3d.yawDeg));
  }

  const rawBeats = extractSpotlightBeats(project.cursorTrack, project.zoomClips, {
    enabled: true,
    strength: spotlightCfg.strength,
    radius: spotlightCfg.radius,
  });

  const clickFocusPoints: CutStudioClickFocusPoint[] = rawBeats.map((beat, idx) => {
    const mapped = mapSourceToTimelineMs(project.videoSegments, beat.timeMs);
    const timelineMs = Math.round(clamp(mapped ?? beat.timeMs, 0, durationMs));
    return {
      id: `focus-${idx + 1}`,
      timeMs: beat.timeMs,
      timelineMs,
      frame: msToFrame(timelineMs, fps),
      timecode: formatSmpteTimecode(timelineMs, fps),
      focusX: round3(beat.focusX),
      focusY: round3(beat.focusY),
      zoomClipId: beat.zoomClipId,
      scale: round3(beat.scale),
      springPreset: beat.springPreset,
      spotlightStrength: round3(spotlightCfg.enabled ? beat.strength : 0),
      spotlightRadius: round3(beat.radius),
      trigger: beat.trigger,
      label: beat.label,
    };
  });

  const keystrokeHudEvents: CutStudioKeystrokeHudEvent[] = [...project.keystrokes]
    .sort((a, b) => a.startMs - b.startMs)
    .map((clip, idx) => {
      const mappedStart = mapSourceToTimelineMs(project.videoSegments, clip.startMs);
      const mappedEnd = mapSourceToTimelineMs(project.videoSegments, clip.endMs);
      const tlStart = Math.round(clamp(mappedStart ?? clip.startMs, 0, durationMs));
      const rawDur = Math.max(100, clip.endMs - clip.startMs);
      const tlEnd = Math.round(clamp(mappedEnd ?? tlStart + rawDur, tlStart + 100, durationMs));
      const startFrame = msToFrame(tlStart, fps);
      const endFrame = Math.max(startFrame + 1, msToFrame(tlEnd, fps));
      return {
        id: clip.id || `key-${idx + 1}`,
        startMs: clip.startMs,
        endMs: clip.endMs,
        timelineStartMs: tlStart,
        timelineEndMs: tlEnd,
        startFrame,
        durationFrames: endFrame - startFrame,
        keys: [...clip.keys],
        label: clip.label || clip.keys.join(" "),
        position: clip.position ?? hudCfg.position,
        variant: clip.variant ?? "shortcut",
        fadeMs: hudCfg.fadeMs,
      };
    });

  const v2Clips: CutStudioV2Clip[] = [];
  const sortedZooms = [...project.zoomClips].sort((a, b) => a.startMs - b.startMs);
  for (let i = 0; i < sortedZooms.length; i++) {
    const z = sortedZooms[i]!;
    const mappedStart = mapSourceToTimelineMs(project.videoSegments, z.startMs);
    const mappedEnd = mapSourceToTimelineMs(project.videoSegments, z.endMs);
    const tlStart = Math.round(clamp(mappedStart ?? z.startMs, 0, durationMs));
    const tlEnd = Math.round(clamp(mappedEnd ?? tlStart + (z.endMs - z.startMs), tlStart + 100, durationMs));
    const startFrame = msToFrame(tlStart, fps);
    const endFrame = Math.max(startFrame + 1, msToFrame(tlEnd, fps));
    const clipSpotEnabled = z.spotlight ?? spotlightCfg.enabled;
    const clipSpotStrength = round3(clamp(z.spotlightStrength ?? spotlightCfg.strength, 0, 1));
    const clipSpotRadius = round3(clamp(z.spotlightRadius ?? spotlightCfg.radius, 0.08, 0.55));
    const scaleLabel = z.scale.toFixed(2).replace(/0$/, "");

    v2Clips.push({
      id: `sf-v2-zoom-${i + 1}`,
      name: `${z.label ? `${z.label} · ` : ""}Spring Auto-Zoom ${scaleLabel}×`,
      nameZh: `${z.label ? `${z.label} · ` : ""}弹簧物理聚焦 ${scaleLabel}×`,
      startMs: tlStart,
      endMs: tlEnd,
      startFrame,
      durationFrames: endFrame - startFrame,
      engine: "screenforge",
      overlayType: "spring-zoom",
      zoomFactor: round3(z.scale),
      focusX: round3(z.focusX),
      focusY: round3(z.focusY),
      springPreset: z.springPreset,
      bezel: bezelStyle,
      tilt3d: {
        enabled: tiltEnabled,
        strength: tiltStrength,
      },
      spotlight: {
        enabled: clipSpotEnabled,
        strength: clipSpotStrength,
        radius: clipSpotRadius,
      },
    });
  }

  if (hudCfg.enabled) {
    for (let i = 0; i < keystrokeHudEvents.length; i++) {
      const k = keystrokeHudEvents[i]!;
      v2Clips.push({
        id: `sf-v2-hud-${i + 1}`,
        name: `Keystroke HUD · ${k.keys.join(" ")}`,
        nameZh: `快捷键浮窗 · ${k.keys.join(" ")}`,
        startMs: k.timelineStartMs,
        endMs: k.timelineEndMs,
        startFrame: k.startFrame,
        durationFrames: k.durationFrames,
        engine: "screenforge",
        overlayType: "keystroke-hud",
        keys: k.keys,
        position: k.position,
      });
    }
  }

  v2Clips.sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id));

  return {
    schema: CUTSTUDIO_OVERLAY_SCHEMA,
    schemaVersion: "1.0",
    sourceTool: "screenforge",
    sourceVersion: SCREENFORGE_VERSION,
    generatedAt: new Date().toISOString(),
    project: {
      id: project.id,
      name: project.name,
      fps,
      width: project.source.width,
      height: project.source.height,
      aspectRatio: project.stage.aspectRatio,
      durationMs,
      totalFrames,
      sourceUri: project.source.videoPath ?? `screenforge://${project.id}/capture.mp4`,
    },
    targetTrack: {
      id: trackId,
      kind: "overlay",
      lane: "V2",
      engine: "screenforge",
    },
    presentation: {
      deviceBezel: {
        style: bezelStyle,
        rawStyle: project.stage.windowFrame,
        windowTitle: project.stage.windowTitle ?? project.name,
        windowUrl: project.stage.windowUrl ?? "",
        cornerRadius: project.stage.cornerRadius,
        paddingPct: project.stage.paddingPct,
        shadowStrength: round3(project.stage.shadowStrength),
        wallpaperPreset: project.stage.wallpaperPreset,
        ...(project.stage.backgroundHex ? { backgroundHex: project.stage.backgroundHex } : {}),
      },
      tilt3d: {
        enabled: tiltEnabled,
        strength: tiltStrength,
        maxPitchDeg: MAX_TILT_PITCH_DEG,
        maxYawDeg: MAX_TILT_YAW_DEG,
        peakPitchDeg: round3(peakPitchDeg),
        peakYawDeg: round3(peakYawDeg),
      },
      spotlight: {
        enabled: spotlightCfg.enabled,
        strength: round3(spotlightCfg.strength),
        radius: round3(spotlightCfg.radius),
      },
      keystrokeHud: {
        enabled: hudCfg.enabled,
        position: hudCfg.position,
        displayMs: hudCfg.displayMs,
        fadeMs: hudCfg.fadeMs,
      },
      webcamPip: {
        enabled: project.webcam.enabled,
        corner: project.webcam.corner,
        shape: project.webcam.shape,
        sizePct: project.webcam.sizePct,
        shrinkOnZoom: project.webcam.shrinkOnZoom,
      },
    },
    clickFocusPoints,
    keystrokeHudEvents,
    v2Clips,
    timelineSummary: {
      zoomClipCount: sortedZooms.length,
      clickFocusCount: clickFocusPoints.length,
      keystrokeCount: keystrokeHudEvents.length,
      v2ClipCount: v2Clips.length,
      durationMs,
      totalFrames,
    },
  };
}
