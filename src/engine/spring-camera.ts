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
  MAX_SPOTLIGHT_RADIUS,
  MIN_SPOTLIGHT_RADIUS,
  SPRING_PRESETS,
  type ScreenForgeProject,
  type SpringPreset,
  type ZoomClip,
  clamp,
  resolveSpotlightConfig,
} from "../types/project.js";
import { getTimelineDurationMs, mapTimelineToSourceMs } from "./timeline.js";

export const FIXED_PHYSICS_HZ = 120;
export const FIXED_STEP_SEC = 1 / FIXED_PHYSICS_HZ;
export const DEFAULT_RIPPLE_DURATION_MS = 520;
export const MAX_TILT_YAW_DEG = 8.5;
export const MAX_TILT_PITCH_DEG = 6.5;
export const TILT_PERSPECTIVE_Z = 3.2;

export interface Tilt3DPoint2D {
  x: number;
  y: number;
  w: number;
}

export interface Tilt3DMatrix2D {
  /** Row-major 3x3 projective homography mapping normalized card [-1,1]^2 -> stage offset */
  homography: [number, number, number, number, number, number, number, number, number];
  /** Best-fit affine transform coefficients (a, b, c, d, e, f) */
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  /** Uniform scale factor <= 1 keeping all projected corners inside card bounds */
  fitScale: number;
  /** Projected 4 corners in normalized card space [-1..1] */
  corners: {
    topLeft: Tilt3DPoint2D;
    topRight: Tilt3DPoint2D;
    bottomRight: Tilt3DPoint2D;
    bottomLeft: Tilt3DPoint2D;
  };
}

export interface CameraTilt3DState {
  enabled: boolean;
  strength: number;
  /** X-axis rotation in degrees, clamped strictly within [-MAX_TILT_PITCH_DEG, MAX_TILT_PITCH_DEG] */
  pitchDeg: number;
  /** Y-axis rotation in degrees, clamped strictly within [-MAX_TILT_YAW_DEG, MAX_TILT_YAW_DEG] */
  yawDeg: number;
  /** Specular edge highlight intensity in [0, 1] */
  specularStrength: number;
  /** Virtual studio key-light highlight angle in radians */
  highlightAngleRad: number;
  /** Deterministic perspective projection matrix & corner bounds */
  matrix: Tilt3DMatrix2D;
}

export interface CameraSpotlightState {
  enabled: boolean;
  /** Effective smooth spotlight dimming intensity in [0, 1] */
  intensity: number;
  /** Configured maximum spotlight strength in [0, 1] */
  strength: number;
  /** Luminous highlight circle radius fraction in [0.08, 0.55] */
  radius: number;
  /** Highlight focus X in normalized source coordinates [0, 1] */
  focusX: number;
  /** Highlight focus Y in normalized source coordinates [0, 1] */
  focusY: number;
  /** Smoothly damped spotlight expansion progress in [0, 1] */
  progress: number;
}

export interface KeystrokeEnvelope {
  visible: boolean;
  /** Smoothstep-eased opacity in [0, 1] */
  opacity: number;
  /** Normalized vertical enter/exit lift in [-0.35, 1] */
  offsetYNorm: number;
  /** Subtle scale-in factor in [0.94, 1] */
  scale: number;
  phase: "hidden" | "fade-in" | "hold" | "fade-out";
}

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
  /** Velocity-driven subtle 3D perspective tilt state */
  tilt3d: CameraTilt3DState;
  /** Smart click spotlight vignette state */
  spotlight: CameraSpotlightState;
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

/** Strictly critically-damped (zeta ~= 1.006) tilt spring: zero overshoot, zero jitter. */
const TILT_SMOOTHING_SPRING: SpringParams = {
  stiffness: 180,
  damping: 27,
  mass: 1.0,
};

/** Smooth critically-damped spotlight vignette expansion/retraction spring. */
const SPOTLIGHT_SMOOTHING_SPRING: SpringParams = {
  stiffness: 165,
  damping: 26,
  mass: 1.0,
};

/**
 * Pure deterministic spotlight state builder, strictly clamped across all numeric bounds.
 */
export function buildSpotlightState(
  progress: number,
  focusX: number,
  focusY: number,
  strength: number,
  radius: number,
  enabled: boolean,
): CameraSpotlightState {
  const safeStrength = clamp(Number.isFinite(strength) ? strength : 0, 0, 1);
  const safeRadius = clamp(Number.isFinite(radius) ? radius : 0.24, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS);
  const safeX = clamp(Number.isFinite(focusX) ? focusX : 0.5, 0, 1);
  const safeY = clamp(Number.isFinite(focusY) ? focusY : 0.5, 0, 1);
  if (!enabled || safeStrength <= 1e-6) {
    return {
      enabled: false,
      intensity: 0,
      strength: safeStrength,
      radius: safeRadius,
      focusX: safeX,
      focusY: safeY,
      progress: 0,
    };
  }
  const safeProgress = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  const eased = safeProgress * safeProgress * (3 - 2 * safeProgress);
  return {
    enabled: true,
    intensity: clamp(eased * safeStrength, 0, 1),
    strength: safeStrength,
    radius: safeRadius,
    focusX: safeX,
    focusY: safeY,
    progress: safeProgress,
  };
}

/**
 * Projects a normalized card coordinate `(u, v)` in `[-1, 1]^2` under pitch (X) and yaw (Y)
 * perspective rotation with guaranteed positive homogeneous denominator `w >= 0.5`.
 */
export function projectTilt3DPoint(
  u: number,
  v: number,
  pitchRad: number,
  yawRad: number,
  perspectiveZ: number = TILT_PERSPECTIVE_Z,
): Tilt3DPoint2D {
  const safeU = Number.isFinite(u) ? u : 0;
  const safeV = Number.isFinite(v) ? v : 0;
  const safeD = Math.max(1.8, Number.isFinite(perspectiveZ) ? perspectiveZ : TILT_PERSPECTIVE_Z);
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);

  const x3 = safeU * cosY;
  const y3 = safeU * sinP * sinY + safeV * cosP;
  const z3 = -safeU * cosP * sinY + safeV * sinP;
  const w = Math.max(0.5, 1 - z3 / safeD);
  return {
    x: x3 / w,
    y: y3 / w,
    w,
  };
}

/**
 * Builds the deterministic 3x3 projective homography, affine approximation, fit scale,
 * and 4 projected corner coordinates for a bounded `(pitchDeg, yawDeg)` tilt.
 */
export function buildTilt3DMatrix(
  pitchDeg: number,
  yawDeg: number,
  perspectiveZ: number = TILT_PERSPECTIVE_Z,
): Tilt3DMatrix2D {
  const clampedPitch = clamp(Number.isFinite(pitchDeg) ? pitchDeg : 0, -MAX_TILT_PITCH_DEG, MAX_TILT_PITCH_DEG);
  const clampedYaw = clamp(Number.isFinite(yawDeg) ? yawDeg : 0, -MAX_TILT_YAW_DEG, MAX_TILT_YAW_DEG);
  const pitchRad = (clampedPitch * Math.PI) / 180;
  const yawRad = (clampedYaw * Math.PI) / 180;
  const safeD = Math.max(1.8, Number.isFinite(perspectiveZ) ? perspectiveZ : TILT_PERSPECTIVE_Z);

  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);

  const nz = (v: number) => (Object.is(v, -0) ? 0 : v);
  const homography: [number, number, number, number, number, number, number, number, number] = [
    nz(cosY),
    0,
    0,
    nz(sinP * sinY),
    nz(cosP),
    0,
    nz((cosP * sinY) / safeD),
    nz(-sinP / safeD),
    1,
  ];

  const topLeft = projectTilt3DPoint(-1, -1, pitchRad, yawRad, safeD);
  const topRight = projectTilt3DPoint(1, -1, pitchRad, yawRad, safeD);
  const bottomRight = projectTilt3DPoint(1, 1, pitchRad, yawRad, safeD);
  const bottomLeft = projectTilt3DPoint(-1, 1, pitchRad, yawRad, safeD);

  const maxExtent = Math.max(
    1,
    Math.abs(topLeft.x),
    Math.abs(topLeft.y),
    Math.abs(topRight.x),
    Math.abs(topRight.y),
    Math.abs(bottomRight.x),
    Math.abs(bottomRight.y),
    Math.abs(bottomLeft.x),
    Math.abs(bottomLeft.y),
  );
  const fitScale = 1 / maxExtent;

  return {
    homography,
    a: cosY * fitScale,
    b: sinP * sinY * fitScale,
    c: 0,
    d: cosP * fitScale,
    e: 0,
    f: 0,
    fitScale,
    corners: { topLeft, topRight, bottomRight, bottomLeft },
  };
}

/**
 * Constructs a complete bounded `CameraTilt3DState` from smoothed `(pitchDeg, yawDeg)`.
 */
export function buildTilt3DState(
  pitchDeg: number,
  yawDeg: number,
  strength: number,
  enabled: boolean,
): CameraTilt3DState {
  const safeStrength = enabled ? clamp(Number.isFinite(strength) ? strength : 0, 0, 1) : 0;
  if (!enabled || safeStrength <= 1e-6) {
    return {
      enabled: false,
      strength: clamp(Number.isFinite(strength) ? strength : 0, 0, 1),
      pitchDeg: 0,
      yawDeg: 0,
      specularStrength: 0,
      highlightAngleRad: 0,
      matrix: buildTilt3DMatrix(0, 0),
    };
  }
  const safePitch = clamp(Number.isFinite(pitchDeg) ? pitchDeg : 0, -MAX_TILT_PITCH_DEG, MAX_TILT_PITCH_DEG);
  const safeYaw = clamp(Number.isFinite(yawDeg) ? yawDeg : 0, -MAX_TILT_YAW_DEG, MAX_TILT_YAW_DEG);
  const normMag = Math.hypot(safeYaw / MAX_TILT_YAW_DEG, safePitch / MAX_TILT_PITCH_DEG);
  const specularStrength = clamp(normMag * (0.45 + 0.55 * safeStrength), 0, 1);
  const highlightAngleRad = normMag > 1e-5 ? Math.atan2(safePitch, safeYaw) : 0;
  return {
    enabled: true,
    strength: safeStrength,
    pitchDeg: safePitch,
    yawDeg: safeYaw,
    specularStrength,
    highlightAngleRad,
    matrix: buildTilt3DMatrix(safePitch, safeYaw),
  };
}

/**
 * Pure deterministic velocity -> 3D tilt mapping using smooth bounded `tanh` saturation.
 * Strictly zero jitter and asymptotically bounded for any finite or non-finite velocity input.
 */
export function computeVelocityTilt3D(
  vx: number,
  vy: number,
  scaleVelocity: number,
  strength: number,
  enabled = true,
): CameraTilt3DState {
  const safeStrength = enabled ? clamp(Number.isFinite(strength) ? strength : 0, 0, 1) : 0;
  if (!enabled || safeStrength <= 1e-6) {
    return buildTilt3DState(0, 0, strength, false);
  }
  const safeVx = Number.isFinite(vx) ? vx : 0;
  const safeVy = Number.isFinite(vy) ? vy : 0;
  const safeSv = Number.isFinite(scaleVelocity) ? scaleVelocity : 0;
  const yawDeg = Math.tanh(safeVx * 1.45) * MAX_TILT_YAW_DEG * safeStrength;
  const pitchDeg = Math.tanh(-safeVy * 1.45 + safeSv * 0.14) * MAX_TILT_PITCH_DEG * safeStrength;
  return buildTilt3DState(pitchDeg, yawDeg, safeStrength, true);
}

/**
 * Deterministic smoothstep fade-in / hold / fade-out envelope for Keystroke HUD capsules.
 */
export function evaluateKeystrokeEnvelope(
  clip: Pick<KeystrokeClip, "startMs" | "endMs">,
  sourceMs: number,
  fadeMs = 180,
): KeystrokeEnvelope {
  if (!Number.isFinite(sourceMs) || sourceMs < clip.startMs || sourceMs > clip.endMs) {
    return { visible: false, opacity: 0, offsetYNorm: 1, scale: 0.94, phase: "hidden" };
  }
  const duration = Math.max(1, clip.endMs - clip.startMs);
  const effFade = clamp(Number.isFinite(fadeMs) ? fadeMs : 180, 1, duration * 0.45);
  const elapsed = sourceMs - clip.startMs;
  const remaining = clip.endMs - sourceMs;
  const smoothstep = (t: number) => {
    const u = clamp(t, 0, 1);
    return u * u * (3 - 2 * u);
  };

  if (elapsed < effFade) {
    const e = smoothstep(elapsed / effFade);
    return {
      visible: e > 0.001,
      opacity: e,
      offsetYNorm: 1 - e,
      scale: 0.94 + 0.06 * e,
      phase: "fade-in",
    };
  }
  if (remaining < effFade) {
    const e = smoothstep(remaining / effFade);
    return {
      visible: e > 0.001,
      opacity: e,
      offsetYNorm: -0.35 * (1 - e),
      scale: 0.96 + 0.04 * e,
      phase: "fade-out",
    };
  }
  return {
    visible: true,
    opacity: 1,
    offsetYNorm: 0,
    scale: 1,
    phase: "hold",
  };
}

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
  let tiltPitch: Spring1DState = { value: 0, velocity: 0 };
  let tiltYaw: Spring1DState = { value: 0, velocity: 0 };
  let spotProgress: Spring1DState = { value: 0, velocity: 0 };
  let spotX: Spring1DState = { value: initialCursor.x, velocity: 0 };
  let spotY: Spring1DState = { value: initialCursor.y, velocity: 0 };
  const tiltEnabled = project.stage.tilt3dEnabled !== false;
  const tiltStrength = clamp(project.stage.tilt3dStrength ?? 0.45, 0, 1);
  const spotBase = resolveSpotlightConfig(project.stage);
  let lastSpotStrength = spotBase.strength;
  let lastSpotRadius = spotBase.radius;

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

      if (tiltEnabled && tiltStrength > 1e-6) {
        const targetTilt = computeVelocityTilt3D(camX.velocity, camY.velocity, camScale.velocity, tiltStrength, true);
        tiltPitch = stepSpring1D(tiltPitch, targetTilt.pitchDeg, TILT_SMOOTHING_SPRING, FIXED_STEP_SEC);
        tiltYaw = stepSpring1D(tiltYaw, targetTilt.yawDeg, TILT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      } else {
        tiltPitch = { value: 0, velocity: 0 };
        tiltYaw = { value: 0, velocity: 0 };
      }

      const clipSpotEnabled = zoom ? (zoom.spotlight ?? spotBase.enabled) : spotBase.enabled;
      const effSpotStrength = clamp(zoom?.spotlightStrength ?? spotBase.strength, 0, 1);
      const effSpotRadius = clamp(
        zoom?.spotlightRadius ?? spotBase.radius,
        MIN_SPOTLIGHT_RADIUS,
        MAX_SPOTLIGHT_RADIUS,
      );
      if (zoom && clipSpotEnabled && effSpotStrength > 1e-6) {
        lastSpotStrength = effSpotStrength;
        lastSpotRadius = effSpotRadius;
        const zoomEngage = clamp((camScale.value - 1.02) / 0.28, 0.25, 1);
        spotProgress = stepSpring1D(spotProgress, zoomEngage, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
        spotX = stepSpring1D(spotX, targetX, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
        spotY = stepSpring1D(spotY, targetY, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
      } else if (spotBase.enabled && spotBase.strength > 1e-6) {
        const tailEngage = clamp((camScale.value - 1.04) / 0.36, 0, 1);
        spotProgress = stepSpring1D(spotProgress, tailEngage, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
        spotX = stepSpring1D(spotX, curX.value, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
        spotY = stepSpring1D(spotY, curY.value, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      } else {
        spotProgress = { value: 0, velocity: 0 };
      }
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
      tilt3d: buildTilt3DState(tiltPitch.value, tiltYaw.value, tiltStrength, tiltEnabled),
      spotlight: buildSpotlightState(
        spotProgress.value,
        spotX.value,
        spotY.value,
        activeZoom?.spotlightStrength ?? lastSpotStrength,
        activeZoom?.spotlightRadius ?? lastSpotRadius,
        activeZoom ? (activeZoom.spotlight ?? spotBase.enabled) : spotBase.enabled,
      ),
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
  let tiltPitch: Spring1DState = { value: 0, velocity: 0 };
  let tiltYaw: Spring1DState = { value: 0, velocity: 0 };
  let spotProgress: Spring1DState = { value: 0, velocity: 0 };
  let spotX: Spring1DState = { value: initialCursor.x, velocity: 0 };
  let spotY: Spring1DState = { value: initialCursor.y, velocity: 0 };
  const tiltEnabled = project.stage.tilt3dEnabled !== false;
  const tiltStrength = clamp(project.stage.tilt3dStrength ?? 0.45, 0, 1);
  const spotBase = resolveSpotlightConfig(project.stage);
  let lastSpotStrength = spotBase.strength;
  let lastSpotRadius = spotBase.radius;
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

    if (tiltEnabled && tiltStrength > 1e-6) {
      const targetTilt = computeVelocityTilt3D(camX.velocity, camY.velocity, camScale.velocity, tiltStrength, true);
      tiltPitch = stepSpring1D(tiltPitch, targetTilt.pitchDeg, TILT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      tiltYaw = stepSpring1D(tiltYaw, targetTilt.yawDeg, TILT_SMOOTHING_SPRING, FIXED_STEP_SEC);
    } else {
      tiltPitch = { value: 0, velocity: 0 };
      tiltYaw = { value: 0, velocity: 0 };
    }

    const clipSpotEnabled = zoom ? (zoom.spotlight ?? spotBase.enabled) : spotBase.enabled;
    const effSpotStrength = clamp(zoom?.spotlightStrength ?? spotBase.strength, 0, 1);
    const effSpotRadius = clamp(
      zoom?.spotlightRadius ?? spotBase.radius,
      MIN_SPOTLIGHT_RADIUS,
      MAX_SPOTLIGHT_RADIUS,
    );
    if (zoom && clipSpotEnabled && effSpotStrength > 1e-6) {
      lastSpotStrength = effSpotStrength;
      lastSpotRadius = effSpotRadius;
      const zoomEngage = clamp((camScale.value - 1.02) / 0.28, 0.25, 1);
      spotProgress = stepSpring1D(spotProgress, zoomEngage, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      spotX = stepSpring1D(spotX, targetX, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
      spotY = stepSpring1D(spotY, targetY, CURSOR_SMOOTHING_SPRING, FIXED_STEP_SEC);
    } else if (spotBase.enabled && spotBase.strength > 1e-6) {
      const tailEngage = clamp((camScale.value - 1.04) / 0.36, 0, 1);
      spotProgress = stepSpring1D(spotProgress, tailEngage, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      spotX = stepSpring1D(spotX, curX.value, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
      spotY = stepSpring1D(spotY, curY.value, SPOTLIGHT_SMOOTHING_SPRING, FIXED_STEP_SEC);
    } else {
      spotProgress = { value: 0, velocity: 0 };
    }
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
    tilt3d: buildTilt3DState(tiltPitch.value, tiltYaw.value, tiltStrength, tiltEnabled),
    spotlight: buildSpotlightState(
      spotProgress.value,
      spotX.value,
      spotY.value,
      activeZoom?.spotlightStrength ?? lastSpotStrength,
      activeZoom?.spotlightRadius ?? lastSpotRadius,
      activeZoom ? (activeZoom.spotlight ?? spotBase.enabled) : spotBase.enabled,
    ),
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
      const tiltEnabled = project.stage.tilt3dEnabled !== false;
      const tiltStrength = clamp(project.stage.tilt3dStrength ?? 0.45, 0, 1);
      const spotEnabled = a.spotlight.enabled || b.spotlight.enabled;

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
        tilt3d: buildTilt3DState(
          lerp(a.tilt3d.pitchDeg, b.tilt3d.pitchDeg),
          lerp(a.tilt3d.yawDeg, b.tilt3d.yawDeg),
          tiltStrength,
          tiltEnabled,
        ),
        spotlight: buildSpotlightState(
          lerp(a.spotlight.progress, b.spotlight.progress),
          lerp(a.spotlight.focusX, b.spotlight.focusX),
          lerp(a.spotlight.focusY, b.spotlight.focusY),
          lerp(a.spotlight.strength, b.spotlight.strength),
          lerp(a.spotlight.radius, b.spotlight.radius),
          spotEnabled,
        ),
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
