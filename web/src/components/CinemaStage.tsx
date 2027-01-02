import { useEffect, useMemo, useRef } from "react";
import {
  type CameraFrameState,
  type RedactionMask,
  type CameraTrackEvaluator,
  type ScreenForgeProject,
  clamp,
  toggleProjectSilenceCut,
  getTimelineDurationMs,
  resolveOutputDimensions,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES, formatTimecode } from "../i18n.js";
import { MaskSelection } from "./SourceMasks.js";
import { type StageFrameLayout, computeStageLayout, renderStageFrame } from "../canvas/stage-renderer.js";

interface CinemaStageProps {
  locale: Locale;
  project: ScreenForgeProject;
  evaluator: CameraTrackEvaluator;
  playheadMs: number;
  isPlaying: boolean;
  playbackRate: number;
  canUndo: boolean;
  canRedo: boolean;
  videoEl: HTMLVideoElement | null;
  webcamEl: HTMLVideoElement | null;
  wallpaperImg: HTMLImageElement | null;
  selectedZoomId: string | null;
  selectingMask: boolean;
  movingMaskId: string | null;
  onAddMask: (mask: RedactionMask) => void;
  onTogglePlay: () => void;
  onSeek: (ms: number) => void;
  onChangeRate: (rate: number) => void;
  onSplit: () => void;
  onAddZoom: () => void;
  onToggleSilenceCut: () => void;
  onRerunAutoZoom: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onStageClickFocus: (focusX: number, focusY: number) => void;
}

export function CinemaStage({
  locale,
  project,
  evaluator,
  playheadMs,
  isPlaying,
  playbackRate,
  canUndo,
  canRedo,
  videoEl,
  webcamEl,
  wallpaperImg,
  selectedZoomId,
  selectingMask, movingMaskId,
  onAddMask,
  onTogglePlay,
  onSeek,
  onChangeRate,
  onSplit,
  onAddZoom,
  onToggleSilenceCut,
  onRerunAutoZoom,
  onUndo,
  onRedo,
  onStageClickFocus,
}: CinemaStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const lastLayoutRef = useRef<StageFrameLayout | null>(null);
  const presented = useRef<number | null>(null);
  useEffect(() => {
    presented.current = null;
    if (!videoEl?.requestVideoFrameCallback || !project.redactionMasks?.length) return;
    let request: number;
    const track = (_now: number, frame: VideoFrameCallbackMetadata) => {
      presented.current = frame.mediaTime * 1000;
      request = videoEl.requestVideoFrameCallback(track);
    };
    request = videoEl.requestVideoFrameCallback(track);
    return () => videoEl.cancelVideoFrameCallback(request);
  }, [videoEl, project.redactionMasks]);
  const t = MESSAGES[locale];

  const durationMs = getTimelineDurationMs(project);
  const frame: CameraFrameState = useMemo(
    () => evaluator.at(playheadMs),
    [evaluator, playheadMs],
  );

  // Preview resolution keeps 60fps razor-sharp while matching exact aspect ratio
  const previewDim = useMemo(() => {
    const full = resolveOutputDimensions(project.stage.aspectRatio, "1080p");
    const scale = Math.min(1, 1280 / Math.max(full.width, full.height));
    return {
      width: Math.round((full.width * scale) / 2) * 2,
      height: Math.round((full.height * scale) / 2) * 2,
    };
  }, [project.stage.aspectRatio]);

  // Potential or actual dead-air savings display
  const silenceSavedSec = useMemo(
    () => toggleProjectSilenceCut(project, true).report.savedMs / 1000,
    [project],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      lastLayoutRef.current = renderStageFrame(
        ctx, project, frame, previewDim.width, previewDim.height,
        { videoEl, webcamEl, wallpaperImg, sourceSample: presented.current == null ? undefined :
          { startMs: presented.current, endMs: presented.current } },
      );
    };
    draw();
    // Paused videos decode asynchronously after scrubbing or reopening.
    for (const el of [videoEl, webcamEl]) {
      el?.addEventListener("loadeddata", draw);
      el?.addEventListener("seeked", draw);
    }
    return () => {
      for (const el of [videoEl, webcamEl]) {
        el?.removeEventListener("loadeddata", draw);
        el?.removeEventListener("seeked", draw);
      }
    };
  }, [project, frame, previewDim, videoEl, webcamEl, wallpaperImg, isPlaying]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const layout = lastLayoutRef.current;
    if (!canvas || !layout) return;
    const rect = canvas.getBoundingClientRect();
    const cx = ((e.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const cy = ((e.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    const relX = (cx - layout.contentX) / Math.max(1, layout.contentW);
    const relY = (cy - layout.contentY) / Math.max(1, layout.contentH);
    const sourceX = clamp(frame.viewport.x + relX * frame.viewport.width, 0.05, 0.95);
    const sourceY = clamp(frame.viewport.y + relY * frame.viewport.height, 0.05, 0.95);
    onStageClickFocus(Math.round(sourceX * 1000) / 1000, Math.round(sourceY * 1000) / 1000);
  };

  return (
    <section className="stage-column" aria-label="Cinema preview stage">
      <div className="stage-viewport">
        <div
          className="stage-canvas-wrap"
          style={{
            aspectRatio: `${previewDim.width} / ${previewDim.height}`,
          }}
        >
          <canvas
            ref={canvasRef}
            width={previewDim.width}
            height={previewDim.height}
            className="stage-canvas"
            data-testid="cinema-stage-canvas"
            onClick={handleCanvasClick}
            title={selectedZoomId ? t.focusTip : undefined}
          />

          {selectingMask && <MaskSelection moving={project.redactionMasks?.find(mask => mask.id === movingMaskId)} frame={frame} width={previewDim.width} height={previewDim.height}
            layout={computeStageLayout(project, previewDim.width, previewDim.height)} onAdd={onAddMask} />}
          <div className="stage-hud-overlay">
            <div className="telemetry-chip">
              <span
                className="status-dot"
                style={{ background: frame.activeZoomClipId ? "var(--cobalt)" : "var(--emerald)" }}
              />
              <span>{project.source.syntheticDemo ? t.demoBadge : t.recordedBadge}</span>
            </div>

            <div style={{ display: "flex", gap: 6 }}>
              <div className="telemetry-chip tabular" data-testid="zoom-scale-readout">
                <span>{t.springScale}</span>
                <strong style={{ color: frame.scale > 1.04 ? "#60A5FA" : "var(--ink-primary)" }}>
                  {frame.scale.toFixed(2)}×
                </strong>
              </div>
              {frame.motionBlurMagnitude > 0.05 && (
                <div className="telemetry-chip tabular hide-mobile">
                  <span>{t.motionBlur}</span>
                  <strong style={{ color: "var(--amber)" }}>
                    {Math.round(frame.motionBlurMagnitude * 100)}%
                  </strong>
                </div>
              )}
              {frame.tilt3d?.enabled &&
                (Math.abs(frame.tilt3d.yawDeg) > 0.08 || Math.abs(frame.tilt3d.pitchDeg) > 0.08) && (
                  <div className="telemetry-chip tabular hide-mobile" data-testid="tilt-readout">
                    <span>{t.tiltBadge}</span>
                    <strong style={{ color: "#34D399" }}>
                      {frame.tilt3d.yawDeg >= 0 ? "+" : ""}
                      {frame.tilt3d.yawDeg.toFixed(1)}°
                    </strong>
                  </div>
                )}
              {frame.spotlight?.enabled && frame.spotlight.intensity > 0.05 && (
                <div className="telemetry-chip tabular hide-mobile" data-testid="spotlight-readout">
                  <span>{t.spotlightBadge}</span>
                  <strong style={{ color: "#93C5FD" }}>
                    {Math.round(frame.spotlight.intensity * 100)}%
                  </strong>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="transport-bar">
        <div className="transport-group">
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={() => onSeek(0)}
            aria-label="Jump to start"
            title="00:00.00"
          >
            |&lt;
          </button>

          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onTogglePlay}
            data-testid="play-toggle-btn"
          >
            {isPlaying ? `❚❚ ${t.pause}` : `▶ ${t.play}`}
          </button>

          <div className="timecode-readout" data-testid="timecode-readout">
            {formatTimecode(playheadMs)} <span>/ {formatTimecode(durationMs)}</span>
          </div>

          <div className="seg-group hide-mobile" role="group" aria-label="Playback speed">
            {[0.5, 1, 1.5, 2].map((rate) => (
              <button
                key={rate}
                type="button"
                className={`seg-btn tabular${playbackRate === rate ? " active" : ""}`}
                onClick={() => onChangeRate(rate)}
              >
                {rate}×
              </button>
            ))}
          </div>
        </div>

        <div className="transport-group">
          <button type="button" className="btn btn-sm" onClick={onSplit} title="Split Clip (S)">
            ✂ {t.splitClip}
          </button>

          <button
            type="button"
            className="btn btn-sm btn-cobalt"
            onClick={onAddZoom}
            data-testid="add-zoom-btn"
            title="Add Zoom Keyframe (Z)"
          >
            + {t.addZoom}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${project.audio.silenceCutEnabled ? "btn-emerald" : ""}`}
            onClick={onToggleSilenceCut}
            data-testid="silence-cut-btn"
          >
            <span>{project.audio.silenceCutEnabled ? `✓ ${t.silenceCutActive}` : t.autoSilenceCut}</span>
            {silenceSavedSec > 0.05 && (
              <span className="tabular" style={{ opacity: 0.9 }}>
                -{silenceSavedSec.toFixed(1)}s
              </span>
            )}
          </button>

          <button
            type="button"
            className="btn btn-sm hide-mobile"
            onClick={onRerunAutoZoom}
            title={t.autoZoom}
          >
            ↺ {t.autoZoom}
          </button>

          <button
            type="button"
            className="btn btn-sm btn-icon hide-mobile"
            onClick={onUndo}
            disabled={!canUndo}
            title={`${t.undo} (⌘Z)`}
            aria-label={t.undo}
          >
            ↶
          </button>
          <button
            type="button"
            className="btn btn-sm btn-icon hide-mobile"
            onClick={onRedo}
            disabled={!canRedo}
            title={`${t.redo} (⇧⌘Z)`}
            aria-label={t.redo}
          >
            ↷
          </button>
        </div>
      </div>
    </section>
  );
}
