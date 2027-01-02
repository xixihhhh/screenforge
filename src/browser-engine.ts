/**
 * ScreenForge Browser-Safe Engine Entrypoint.
 *
 * ZERO Node-only imports (`node:*`, `sql.js`, `child_process`).
 * Powers 100% offline GitHub Pages Studio with the exact same 2nd-order spring physics,
 * auto-zoom clustering, keystroke HUD synthesizer, PCM silence detector, FCPXML v1.10,
 * shot-manifest v1.0, SRT/VTT caption exporters, and FFmpeg render plan compiler.
 */

export {
  SCREENFORGE_VERSION,
  SCREENFORGE_SCHEMA_VERSION,
  DEFAULT_SPOTLIGHT_STRENGTH,
  DEFAULT_SPOTLIGHT_RADIUS,
  MIN_SPOTLIGHT_RADIUS,
  MAX_SPOTLIGHT_RADIUS,
  DEVICE_BEZEL_STYLES,
  SPRING_PRESETS,
  WALLPAPER_PRESETS,
  clamp,
  resolveOutputDimensions,
  normalizeWindowFrame,
  resolveDeviceBezel,
  defaultKeystrokeHudConfig,
  defaultSpotlightConfig,
  resolveSpotlightConfig,
  defaultStageStyle,
  defaultWebcamTrack,
  validateProject,
  validateRedactionMasks,
  normalizeProject,
  applyStudioPresentation,
} from "./types/project.js";

export type {
  AspectRatio,
  SpringPreset,
  SpringPresetSpec,
  DeviceBezelStyle,
  WindowFrameStyle,
  WallpaperPresetId,
  WallpaperPresetSpec,
  WebcamCorner,
  WebcamShape,
  KeystrokePosition,
  KeystrokeHudConfig,
  SpotlightConfig,
  StudioPresentationPatch,
  RenderPreset,
  CursorEventKind,
  ModifierKey,
  VideoSegment,
  ZoomClip,
  WebcamPipClip,
  WebcamPipTrack,
  KeystrokeClip,
  SilenceRegion,
  CaptionCue,
  AudioTrack,
  StageStyle,
  CursorEvent,
  CursorTrack,
  MediaAsset,
  MediaKind,
  MediaSourceRef,
  ScreenForgeProject,
  RedactionMask,
  ProjectSummary,
  ProjectValidationResult,
} from "./types/project.js";

export {
  getSegmentsDurationMs,
  getTimelineDurationMs,
  mapTimelineToSourceMs,
  mapSourceToTimelineMs,
  packVideoSegments,
  splitVideoSegment,
  removeVideoSegment,
  trimVideoSegment,
  applySilenceRegionsToSegments,
  restoreUneditedSegments,
  computeTimeSaved,
  clampZoomClip,
  normalizeZoomClips,
  toggleProjectSilenceCut,
} from "./engine/timeline.js";

export type { TimelineSourceMapping, TimeSavedReport } from "./engine/timeline.js";

export {
  FIXED_PHYSICS_HZ,
  FIXED_STEP_SEC,
  DEFAULT_RIPPLE_DURATION_MS,
  MAX_TILT_YAW_DEG,
  MAX_TILT_PITCH_DEG,
  TILT_PERSPECTIVE_Z,
  stepSpring1D,
  projectTilt3DPoint,
  buildTilt3DMatrix,
  buildTilt3DState,
  computeVelocityTilt3D,
  buildSpotlightState,
  evaluateKeystrokeEnvelope,
  clampCameraViewport,
  sampleRawCursorAt,
  evaluateCameraTimeline,
  evaluateCameraAt,
  createCameraEvaluator,
} from "./engine/spring-camera.js";

export type {
  Spring1DState,
  SpringParams,
  Tilt3DPoint2D,
  Tilt3DMatrix2D,
  CameraTilt3DState,
  CameraSpotlightState,
  KeystrokeEnvelope,
  CameraViewport,
  ClampedCameraTransform,
  ClickRippleState,
  CameraCursorState,
  CameraFrameState,
  CameraTrackEvaluator,
} from "./engine/spring-camera.js";

export { startPageRecorder } from "./telemetry/page-recorder.js";
export type { PageTelemetry, PageRecording } from "./telemetry/page-recorder.js";
export { parsePageTelemetry, importPageTelemetry, telemetryEdits } from "./telemetry/import.js";
export type { PageKeystrokeEvent, ParsedPageTelemetry, TelemetryImportOptions } from "./telemetry/import.js";

export { isShortcutKey, safeCursorEvents } from "./engine/cursor-privacy.js";

export {
  formatKeySymbol,
  formatShortcutTokens,
  parseShortcutString,
  parseCursorTrack,
  generateKeystrokeClips,
  generateAutoZoom,
  extractSpotlightBeats,
  applyAutoZoomToProject,
} from "./engine/auto-zoom.js";

export type { AutoZoomOptions, DetectedHotspot, SpotlightBeat, AutoZoomResult } from "./engine/auto-zoom.js";

export {
  parseWavBuffer,
  encodeWavBuffer,
  computeWaveformPeaks,
  detectSilenceFromSamples,
  detectSilenceFromWav,
  detectSilenceFromPeaks,
  synthesizeDemoSpeechPcm,
} from "./engine/silence-cut.js";

export type {
  DecodedWav,
  SilenceDetectionOptions,
  SilenceCutResult,
} from "./engine/silence-cut.js";

export {
  DEMO_PROJECT_ID,
  DEMO_DURATION_MS,
  createDemoCursorTrack,
  createDemoProject,
} from "./engine/demo-project.js";

export type { CreateDemoProjectOptions } from "./engine/demo-project.js";

export {
  formatSrtTimestamp,
  formatVttTimestamp,
  remapCaptionsForSegments,
  exportSrt,
  exportVtt,
} from "./export/captions.js";

export { exportFcpxml } from "./export/fcpxml.js";
export type { FcpxmlExportOptions } from "./export/fcpxml.js";

export { exportShotManifest } from "./export/shot-manifest.js";
export type {
  ShotManifestTrackKind,
  ShotManifestTrack,
  ShotManifestSubtitle,
  ShotManifestShot,
  UnifiedShotManifest,
} from "./export/shot-manifest.js";

export { CUTSTUDIO_OVERLAY_SCHEMA, exportCutStudioOverlay } from "./export/cutstudio-overlay.js";
export type {
  CutStudioOverlayExportOptions,
  CutStudioClickFocusPoint,
  CutStudioKeystrokeHudEvent,
  CutStudioV2Clip,
  CutStudioOverlayPackageV1,
} from "./export/cutstudio-overlay.js";

export { buildFfmpegRenderPlan, formatCliRenderCommand } from "./render/ffmpeg-plan.js";
export type {
  AudioMastering,
  EncoderPreference,
  VideoEncoder,
  H264Encoder,
  FfmpegPlanOptions,
  FfmpegPassSpec,
  CompiledFfmpegPlan,
} from "./render/ffmpeg-plan.js";

export { sourceMaskBounds, renderStageFrame, computeStageLayout } from "./render/stage-renderer.js";
