import { useEffect, useMemo, useRef } from "react";
import {
  type CameraFrameState,
  type CameraTrackEvaluator,
  type ScreenForgeProject,
  clamp,
  computeTimeSaved,
  getTimelineDurationMs,
  resolveOutputDimensions,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES, formatTimecode } from "../i18n.js";
import { type StageFrameLayout, renderStageFrame } from "../canvas/stage-renderer.js";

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
  const silenceSavedSec = useMemo(() => {
    if (project.audio.silenceCutEnabled) {
      const report = computeTimeSaved(project.source.durationMs, project.videoSegments);
      return report.savedMs / 1000;
    }
    const rawSaved = project.audio.silenceRegions
      .filter((r) => r.enabled)
      .reduce((acc, r) => acc + Math.max(0, r.endMs - r.startMs), 0);
    return rawSaved / 1000;
  }, [project.audio.silenceCutEnabled, project.audio.silenceRegions, project.source.durationMs, project.videoSegments]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== previewDim.width || canvas.height !== previewDim.height) {
      canvas.width = previewDim.width;
      canvas.height = previewDim.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Sync real video element seek when paused or scrubbing
    if (videoEl && Number.isFinite(frame.sourceMs) && videoEl.readyState >= 1) {
      const targetSec = frame.sourceMs / 1000;
      if (Math.abs(videoEl.currentTime - targetSec) > (isPlaying ? 0.18 : 0.03)) {
        try {
          videoEl.currentTime = targetSec;
        } catch {
          // ignore media seek race
        }
      }
    }

    lastLayoutRef.current = renderStageFrame(
      ctx,
      project,
      frame,
      previewDim.width,
      previewDim.height,
      { videoEl, webcamEl, wallpaperImg },
    );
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
            className="stage-canvas"
            data-testid="cinema-stage-canvas"
            onClick={handleCanvasClick}
            title={selectedZoomId ? t.focusTip : undefined}
          />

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
