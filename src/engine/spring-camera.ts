/**
 * 2nd-Order Spring-Damper Camera Physics Engine.
 *
 * Integrates:  m * x'' + c * x' + k * (x - target) = 0
 * via deterministic fixed `1/120s` semi-implicit Euler sub-stepping for
 * complete frame-rate independence across 24fps, 30fps, 60fps, and scrubbed previews.
 *
 * 100% browser-safe — zero Node imports.
 */
import {
  type CaptionCue,
  type CursorTrack,
  type KeystrokeClip,
  SPRING_PRESETS,
  type ScreenForgeProject,
  type SpringPreset,
  type ZoomClip,
  clamp,
} from "../types/project.js";
import { getTimelineDurationMs, mapTimelineToSourceMs } from "./timeline.js";

export const FIXED_PHYSICS_HZ = 120;
export const FIXED_STEP_SEC = 1 / FIXED_PHYSICS_HZ;
export const DEFAULT_RIPPLE_DURATION_MS = 520;

export interface Spring1DState {
  value: number;
  velocity: number;
}

export interface SpringParams {
  stiffness: number;
  damping: number;
  mass: number;
}

export interface CameraViewport {
  /** Normalized top-left X in [0, 1] */
  x: number;
  /** Normalized top-left Y in [0, 1] */
  y: number;
  /** Normalized width = 1 / scale */
  width: number;
  /** Normalized height = 1 / scale */
  height: number;
}

export interface ClampedCameraTransform {
  cx: number;
  cy: number;
  scale: number;
  viewport: CameraViewport;
}

export interface ClickRippleState {
  x: number;
  y: number;
  /** Progress in [0, 1] */
  progress: number;
  /** Smoothly decaying opacity in [0, 1] */
  opacity: number;
  /** Expanding radius in normalized stage width */
  radiusNorm: number;
  button: "left" | "right" | "middle";
}

export interface CameraCursorState {
  /** Smoothed cinema cursor X in [0, 1] */
  x: number;
  /** Smoothed cinema cursor Y in [0, 1] */
  y: number;
  /** Unsmoothed telemetry X in [0, 1] */
  rawX: number;
  /** Unsmoothed telemetry Y in [0, 1] */
  rawY: number;
  visible: boolean;
  pressed: boolean;
}

export interface CameraFrameState {
  timelineMs: number;
  sourceMs: number;
  cx: number;
  cy: number;
  scale: number;
  viewport: CameraViewport;
  /** Camera center velocity in normalized source units / sec */
  vx: number;
  vy: number;
  /** Scalar velocity magnitude */
  speed: number;
  /** Zoom scale velocity in scale units / sec */
  scaleVelocity: number;
  /** Directional motion blur magnitude scaled by stage.motionBlurStrength (0..1) */
  motionBlurMagnitude: number;
  /** Motion blur direction in radians */
  motionBlurAngleRad: number;
  cursor: CameraCursorState;
  activeRipples: ClickRippleState[];
  activeZoomClipId: string | null;
  activeKeystrokes: KeystrokeClip[];
  activeCaption: CaptionCue | null;
  /** Effective PiP scale multiplier (shrinks smoothly during zoom when shrinkOnZoom is on) */
  webcamScaleFactor: number;
  muted: boolean;
}

export interface CameraTrackEvaluator {
  readonly sampleFps: number;
  readonly durationMs: number;
  readonly frames: readonly CameraFrameState[];
  at(timelineMs: number): CameraFrameState;
}

const CURSOR_SMOOTHING_SPRING: SpringParams = {
  stiffness: 420,
  damping: 38,
  mass: 1.0,
};

/**
 * Single fixed-timestep semi-implicit Euler integration step for a 2nd-order damped spring.
 */
export function stepSpring1D(
  state: Spring1DState,
  target: number,
  params: SpringParams,
  dtSec: number = FIXED_STEP_SEC,
): Spring1DState {
  const mass = Math.max(0.05, params.mass);
  const stiffness = Math.max(1, params.stiffness);
  const damping = Math.max(0.5, params.damping);
  const force = stiffness * (target - state.value) - damping * state.velocity;
  const accel = force / mass;
  const velocity = state.velocity + accel * dtSec;
  const value = state.value + velocity * dtSec;
  return { value, velocity };
}

/**
 * Clamps camera center (cx, cy) strictly inside source bounds [0..1] for any zoom scale >= 1.
 * Guarantees zero black edge leaks (`viewport.x >= 0`, `viewport.x + viewport.width <= 1`, etc.).
 */
export function clampCameraViewport(
  cx: number,
  cy: number,
  scale: number,
): ClampedCameraTransform {
  const safeScale = clamp(scale, 1.0, 4.0);
  const width = 1 / safeScale;
  const height = 1 / safeScale;
  const halfW = width * 0.5;
  const halfH = height * 0.5;

  const clampedCx = clamp(cx, halfW, 1 - halfW);
  const clampedCy = clamp(cy, halfH, 1 - halfH);

  // Guard tiny floating-point overshoots at boundaries
  const vx = clamp(clampedCx - halfW, 0, Math.max(0, 1 - width));
  const vy = clamp(clampedCy - halfH, 0, Math.max(0, 1 - height));

  return {
    cx: vx + halfW,
    cy: vy + halfH,
    scale: safeScale,
    viewport: {
      x: vx,
      y: vy,
      width,
      height,
    },
  };
}

interface PositionedEvent {
  tMs: number;
  x: number;
  y: number;
}

function extractPositionedEvents(track: CursorTrack): PositionedEvent[] {
  const out: PositionedEvent[] = [];
  for (const ev of track.events) {
    if (typeof ev.x === "number" && typeof ev.y === "number") {
      out.push({
        tMs: ev.tMs,
        x: clamp(ev.x, 0, 1),
        y: clamp(ev.y, 0, 1),
      });
    }
  }
  out.sort((a, b) => a.tMs - b.tMs);
  return out;
}

/**
 * Samples raw telemetry cursor position at `sourceMs` via binary search + linear interpolation.
 */
export function sampleRawCursorAt(
  positionedEvents: readonly PositionedEvent[],
  sourceMs: number,
): { x: number; y: number } {
  const n = positionedEvents.length;
  if (n === 0) return { x: 0.5, y: 0.5 };
  if (sourceMs <= positionedEvents[0]!.tMs) {
    return { x: positionedEvents[0]!.x, y: positionedEvents[0]!.y };
  }
  if (sourceMs >= positionedEvents[n - 1]!.tMs) {
    return { x: positionedEvents[n - 1]!.x, y: positionedEvents[n - 1]!.y };
  }

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (positionedEvents[mid]!.tMs <= sourceMs) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const a = positionedEvents[lo]!;
  const b = positionedEvents[hi]!;
  const span = Math.max(1e-6, b.tMs - a.tMs);
  const alpha = clamp((sourceMs - a.tMs) / span, 0, 1);
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
  };
}

function findActiveZoomClip(zoomClips: readonly ZoomClip[], sourceMs: number): ZoomClip | null {
  for (let i = zoomClips.length - 1; i >= 0; i--) {
    const clip = zoomClips[i]!;
    if (sourceMs >= clip.startMs && sourceMs <= clip.endMs) {
      return clip;
    }
  }
  return null;
}

function getSpringParams(preset: SpringPreset): SpringParams {
  const spec = SPRING_PRESETS[preset] ?? SPRING_PRESETS.smooth;
  return { stiffness: spec.stiffness, damping: spec.damping, mass: spec.mass };
}

function computeActiveRipples(
  track: CursorTrack,
  sourceMs: number,
  rippleDurationMs = DEFAULT_RIPPLE_DURATION_MS,
): { ripples: ClickRippleState[]; pressed: boolean } {
  const ripples: ClickRippleState[] = [];
  let pressed = false;
  for (const ev of track.events) {
    if (ev.kind !== "click") continue;
    const dt = sourceMs - ev.tMs;
    if (dt >= 0 && dt <= rippleDurationMs) {
      const progress = clamp(dt / rippleDurationMs, 0, 1);
      // Ease-out expansion + quadratic fade
      const eased = 1 - (1 - progress) * (1 - progress);
      ripples.push({
        x: clamp(ev.x ?? 0.5, 0, 1),
        y: clamp(ev.y ?? 0.5, 0, 1),
        progress,
        opacity: Math.max(0, 1 - progress * progress),
        radiusNorm: 0.008 + eased * 0.038,
        button: ev.button ?? "left",
      });
      if (dt <= 110) pressed = true;
    }
  }
  return { ripples, pressed };
}

function findActiveKeystrokes(keystrokes: readonly KeystrokeClip[], sourceMs: number): KeystrokeClip[] {
  return keystrokes.filter((k) => sourceMs >= k.startMs && sourceMs <= k.endMs);
}

function findActiveCaption(captions: readonly CaptionCue[], sourceMs: number): CaptionCue | null {
  for (const cap of captions) {
    if (sourceMs >= cap.startMs && sourceMs <= cap.endMs) return cap;
  }
  return null;
}

function computeWebcamScaleFactor(project: ScreenForgeProject, scale: number): number {
  if (!project.webcam.enabled) return 0;
  if (!project.webcam.shrinkOnZoom) return 1;
  const targetShrink = clamp(project.webcam.shrinkScale ?? 0.68, 0.4, 1.0);
  // Smooth blend from 1.0 (at scale <= 1.1) down to targetShrink (at scale >= 2.0)
  const t = clamp((scale - 1.1) / 0.9, 0, 1);
  return 1 - (1 - targetShrink) * t;
}

/**
 * Evaluates the full camera physics simulation over the project timeline at `fps`,
 * advancing internal springs strictly on the fixed `1/120s` clock for deterministic
 * frame-rate independence.
 */
export function evaluateCameraTimeline(
  project: ScreenForgeProject,
  fps = 60,
): CameraFrameState[] {
  return Array.from(iterateCameraFrames(project, fps));
}

/** Stream frames without retaining the camera path for a long recording. */
export function* iterateCameraFrames(
  project: ScreenForgeProject,
  fps = 60,
): Generator<CameraFrameState> {
  const safeFps = clamp(fps, 1, 120);
  const durationMs = Math.max(100, getTimelineDurationMs(project));
  const positioned = extractPositionedEvents(project.cursorTrack);
  const initialCursor = sampleRawCursorAt(positioned, 0);

  let camX: Spring1DState = { value: 0.5, velocity: 0 };
  let camY: Spring1DState = { value: 0.5, velocity: 0 };
  let camScale: Spring1DState = { value: 1.0, velocity: 0 };
  let curX: Spring1DState = { value: initialCursor.x, velocity: 0 };
  let curY: Spring1DState = { value: initialCursor.y, velocity: 0 };

  let activePreset: SpringPreset = "smooth";
  const frameIntervalMs = 1000 / safeFps;
  const totalFrames = Math.max(1, Math.ceil(durationMs / frameIntervalMs) + 1);

  const stepMs = FIXED_STEP_SEC * 1000;
  let simTick = 0;

  const advanceTo = (targetTimelineMs: number) => {
    // Multiplication by an integer tick matches evaluateCameraAt exactly.
    // Repeated float addition can skip a boundary at 400ms by one tick.
    const targetTick = Math.round(targetTimelineMs / stepMs);
    while (simTick < targetTick) {
      const simTimeMs = ++simTick * stepMs;
      const mapping = mapTimelineToSourceMs(project.videoSegments, simTimeMs);
      const sourceMs = mapping ? mapping.sourceMs : simTimeMs;
      const rawCur = sampleRawCursorAt(positioned, sourceMs);

      curX = stepSpring1D(curX, rawCur.x, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
      curY = stepSpring1D(curY, rawCur.y, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);

      const zoom = findActiveZoomClip(project.zoomClips, sourceMs);
      let targetScale = 1.0;
      let targetX = 0.5;
      let targetY = 0.5;
      if (zoom) {
        activePreset = zoom.springPreset;
        targetScale = clamp(zoom.scale, 1.1, 3.5);
        if (zoom.followCursor) {
          // Blend 72% smooth cursor + 28% anchor focus for calm Cinema Studio framing
          targetX = curX.value * 0.72 + zoom.focusX * 0.28;
          targetY = curY.value * 0.72 + zoom.focusY * 0.28;
        } else {
          targetX = zoom.focusX;
          targetY = zoom.focusY;
        }
      }

      const clampedTarget = clampCameraViewport(targetX, targetY, targetScale);
      const params = getSpringParams(activePreset);
      camX = stepSpring1D(camX, clampedTarget.cx, params, FIXED_STEP_SEC);
      camY = stepSpring1D(camY, clampedTarget.cy, params, FIXED_STEP_SEC);
      camScale = stepSpring1D(camScale, clampedTarget.scale, params, FIXED_STEP_SEC);
    }
  };

  for (let i = 0; i < totalFrames; i++) {
    const timelineMs = Math.min(durationMs, Math.round(i * frameIntervalMs * 100) / 100);
    advanceTo(timelineMs);

    const mapping = mapTimelineToSourceMs(project.videoSegments, timelineMs);
    const sourceMs = mapping ? mapping.sourceMs : timelineMs;
    const rawCur = sampleRawCursorAt(positioned, sourceMs);
    const activeZoom = findActiveZoomClip(project.zoomClips, sourceMs);

    const clamped = clampCameraViewport(camX.value, camY.value, camScale.value);
    const speed = Math.hypot(camX.velocity, camY.velocity);
    const motionBlurMagnitude = clamp(
      speed * 0.55 * clamp(project.stage.motionBlurStrength, 0, 1),
      0,
      1,
    );
    const motionBlurAngleRad = speed > 1e-4 ? Math.atan2(camY.velocity, camX.velocity) : 0;
    const { ripples, pressed } = computeActiveRipples(project.cursorTrack, sourceMs);

    yield {
      timelineMs,
      sourceMs,
      cx: clamped.cx,
      cy: clamped.cy,
      scale: clamped.scale,
      viewport: clamped.viewport,
      vx: camX.velocity,
      vy: camY.velocity,
      speed,
      scaleVelocity: camScale.velocity,
      motionBlurMagnitude,
      motionBlurAngleRad,
      cursor: {
        x: clamp(curX.value, 0, 1),
        y: clamp(curY.value, 0, 1),
        rawX: rawCur.x,
        rawY: rawCur.y,
        visible: project.stage.cursorVisible,
        pressed,
      },
      activeRipples: ripples,
      activeZoomClipId: activeZoom ? activeZoom.id : null,
      activeKeystrokes: findActiveKeystrokes(project.keystrokes, sourceMs),
      activeCaption: findActiveCaption(project.audio.captions, sourceMs),
      webcamScaleFactor: computeWebcamScaleFactor(project, clamped.scale),
      muted: Boolean(project.audio.muted || mapping?.muted),
    };
  }
}

/**
 * Evaluates exact deterministic spring camera state at a single arbitrary `timelineMs`
 * by running fixed `1/120s` integration up to `timelineMs`.
 */
export function evaluateCameraAt(
  project: ScreenForgeProject,
  timelineMs: number,
): CameraFrameState {
  const durationMs = Math.max(100, getTimelineDurationMs(project));
  const clampedMs = clamp(timelineMs, 0, durationMs);
  const positioned = extractPositionedEvents(project.cursorTrack);
  const initialCursor = sampleRawCursorAt(positioned, 0);

  let camX: Spring1DState = { value: 0.5, velocity: 0 };
  let camY: Spring1DState = { value: 0.5, velocity: 0 };
  let camScale: Spring1DState = { value: 1.0, velocity: 0 };
  let curX: Spring1DState = { value: initialCursor.x, velocity: 0 };
  let curY: Spring1DState = { value: initialCursor.y, velocity: 0 };
  let activePreset: SpringPreset = "smooth";

  const stepMs = FIXED_STEP_SEC * 1000;
  const totalSteps = Math.round(clampedMs / stepMs);
  for (let s = 1; s <= totalSteps; s++) {
    const simMs = s * stepMs;
    const mapping = mapTimelineToSourceMs(project.videoSegments, simMs);
    const sourceMs = mapping ? mapping.sourceMs : simMs;
    const rawCur = sampleRawCursorAt(positioned, sourceMs);

    curX = stepSpring1D(curX, rawCur.x, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
    curY = stepSpring1D(curY, rawCur.y, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);

    const zoom = findActiveZoomClip(project.zoomClips, sourceMs);
    let targetScale = 1.0;
    let targetX = 0.5;
    let targetY = 0.5;
    if (zoom) {
      activePreset = zoom.springPreset;
      targetScale = clamp(zoom.scale, 1.1, 3.5);
      if (zoom.followCursor) {
        targetX = curX.value * 0.72 + zoom.focusX * 0.28;
        targetY = curY.value * 0.72 + zoom.focusY * 0.28;
      } else {
        targetX = zoom.focusX;
        targetY = zoom.focusY;
      }
    }

    const clampedTarget = clampCameraViewport(targetX, targetY, targetScale);
    const params = getSpringParams(activePreset);
    camX = stepSpring1D(camX, clampedTarget.cx, params, FIXED_STEP_SEC);
    camY = stepSpring1D(camY, clampedTarget.cy, params, FIXED_STEP_SEC);
    camScale = stepSpring1D(camScale, clampedTarget.scale, params, FIXED_STEP_SEC);
  }

  const mapping = mapTimelineToSourceMs(project.videoSegments, clampedMs);
  const sourceMs = mapping ? mapping.sourceMs : clampedMs;
  const rawCur = sampleRawCursorAt(positioned, sourceMs);
  const activeZoom = findActiveZoomClip(project.zoomClips, sourceMs);
  const clamped = clampCameraViewport(camX.value, camY.value, camScale.value);
  const speed = Math.hypot(camX.velocity, camY.velocity);
  const motionBlurMagnitude = clamp(
    speed * 0.55 * clamp(project.stage.motionBlurStrength, 0, 1),
    0,
    1,
  );
  const motionBlurAngleRad = speed > 1e-4 ? Math.atan2(camY.velocity, camX.velocity) : 0;
  const { ripples, pressed } = computeActiveRipples(project.cursorTrack, sourceMs);

  return {
    timelineMs: clampedMs,
    sourceMs,
    cx: clamped.cx,
    cy: clamped.cy,
    scale: clamped.scale,
    viewport: clamped.viewport,
    vx: camX.velocity,
    vy: camY.velocity,
    speed,
    scaleVelocity: camScale.velocity,
    motionBlurMagnitude,
    motionBlurAngleRad,
    cursor: {
      x: clamp(curX.value, 0, 1),
      y: clamp(curY.value, 0, 1),
      rawX: rawCur.x,
      rawY: rawCur.y,
      visible: project.stage.cursorVisible,
      pressed,
    },
    activeRipples: ripples,
    activeZoomClipId: activeZoom ? activeZoom.id : null,
    activeKeystrokes: findActiveKeystrokes(project.keystrokes, sourceMs),
    activeCaption: findActiveCaption(project.audio.captions, sourceMs),
    webcamScaleFactor: computeWebcamScaleFactor(project, clamped.scale),
    muted: Boolean(project.audio.muted || mapping?.muted),
  };
}

/**
 * Precomputes a fast O(1) scrubbing evaluator for 60fps browser canvas playback.
 */
export function createCameraEvaluator(
  project: ScreenForgeProject,
  sampleFps = 60,
): CameraTrackEvaluator {
  const safeFps = clamp(sampleFps, 15, 120);
  const durationMs = Math.max(100, getTimelineDurationMs(project));
  const frames = evaluateCameraTimeline(project, safeFps);
  const stepMs = 1000 / safeFps;

  return {
    sampleFps: safeFps,
    durationMs,
    frames,
    at(timelineMs: number): CameraFrameState {
      if (frames.length === 0) {
        return evaluateCameraAt(project, timelineMs);
      }
      const clampedMs = clamp(timelineMs, 0, durationMs);
      const exactIndex = clampedMs / stepMs;
      const idx0 = clamp(Math.floor(exactIndex), 0, frames.length - 1);
      const idx1 = clamp(Math.ceil(exactIndex), 0, frames.length - 1);
      const a = frames[idx0]!;
      const b = frames[idx1]!;
      if (idx0 === idx1) return a;
      const t = clamp(exactIndex - idx0, 0, 1);

      const lerp = (u: number, v: number) => u + (v - u) * t;
      const scale = lerp(a.scale, b.scale);
      const clamped = clampCameraViewport(lerp(a.cx, b.cx), lerp(a.cy, b.cy), scale);
      const vx = lerp(a.vx, b.vx);
      const vy = lerp(a.vy, b.vy);
      const speed = Math.hypot(vx, vy);

      return {
        timelineMs: clampedMs,
        sourceMs: mapTimelineToSourceMs(project.videoSegments, clampedMs)?.sourceMs ?? clampedMs,
        cx: clamped.cx,
        cy: clamped.cy,
        scale: clamped.scale,
        viewport: clamped.viewport,
        vx,
        vy,
        speed,
        scaleVelocity: lerp(a.scaleVelocity, b.scaleVelocity),
        motionBlurMagnitude: lerp(a.motionBlurMagnitude, b.motionBlurMagnitude),
        motionBlurAngleRad: speed > 1e-4 ? Math.atan2(vy, vx) : a.motionBlurAngleRad,
        cursor: {
          x: clamp(lerp(a.cursor.x, b.cursor.x), 0, 1),
          y: clamp(lerp(a.cursor.y, b.cursor.y), 0, 1),
          rawX: clamp(lerp(a.cursor.rawX, b.cursor.rawX), 0, 1),
          rawY: clamp(lerp(a.cursor.rawY, b.cursor.rawY), 0, 1),
          visible: a.cursor.visible,
          pressed: t < 0.5 ? a.cursor.pressed : b.cursor.pressed,
        },
        activeRipples: t < 0.5 ? a.activeRipples : b.activeRipples,
        activeZoomClipId: t < 0.5 ? a.activeZoomClipId : b.activeZoomClipId,
        activeKeystrokes: t < 0.5 ? a.activeKeystrokes : b.activeKeystrokes,
        activeCaption: t < 0.5 ? a.activeCaption : b.activeCaption,
        webcamScaleFactor: lerp(a.webcamScaleFactor, b.webcamScaleFactor),
        muted: t < 0.5 ? a.muted : b.muted,
      };
    },
  };
}
