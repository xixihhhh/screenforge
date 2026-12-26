import { useMemo, useRef } from "react";
import {
  type ScreenForgeProject,
  type ZoomClip,
  clamp,
  getTimelineDurationMs,
  mapSourceToTimelineMs,
  mapTimelineToSourceMs,
  remapCaptionsForSegments,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";

interface TimelineProps {
  locale: Locale;
  project: ScreenForgeProject;
  playheadMs: number;
  selectedZoomId: string | null;
  selectedSegmentId: string | null;
  mobileHidden?: boolean;
  onSeek: (ms: number) => void;
  onSelectZoom: (id: string | null) => void;
  onSelectSegment: (id: string | null) => void;
  onBeginDragCheckpoint: () => void;
  onMoveResizeZoom: (id: string, startMs: number, endMs: number) => void;
  onTrimSegment: (id: string, startDeltaMs: number, endDeltaMs: number) => void;
  onToggleWebcam: () => void;
  onFocusPipTab: () => void;
  onFocusKeysTab: () => void;
}

type DragKind = "scrub" | "zoom-move" | "zoom-left" | "zoom-right";

interface ActiveDrag {
  kind: DragKind;
  clipId?: string;
  startClientX: number;
  origStartMs: number;
  origEndMs: number;
  trackWidth: number;
}

export function Timeline({
  locale,
  project,
  playheadMs,
  selectedZoomId,
  selectedSegmentId,
  mobileHidden,
  onSeek,
  onSelectZoom,
  onSelectSegment,
  onBeginDragCheckpoint,
  onMoveResizeZoom,
  onTrimSegment,
  onToggleWebcam,
  onFocusPipTab,
  onFocusKeysTab,
}: TimelineProps) {
  const trackCanvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const t = MESSAGES[locale];

  const durationMs = Math.max(500, getTimelineDurationMs(project));
  const sourceDurationMs = Math.max(500, project.source.durationMs);

  const toPct = (ms: number) => `${clamp((ms / durationMs) * 100, 0, 100).toFixed(3)}%`;

  // Generate ruler tick marks every 2 seconds (or 1s for short clips)
  const ticks = useMemo(() => {
    const stepMs = durationMs <= 8000 ? 1000 : durationMs <= 24000 ? 2000 : 5000;
    const out: Array<{ ms: number; label: string }> = [];
    for (let ms = 0; ms <= durationMs; ms += stepMs) {
      out.push({ ms, label: `${(ms / 1000).toFixed(0)}s` });
    }
    return out;
  }, [durationMs]);

  // Map source-domain ZoomClips onto current edited timeline coordinates
  const mappedZoomClips = useMemo(() => {
    const out: Array<{ clip: ZoomClip; tlStart: number; tlEnd: number }> = [];
    for (const clip of project.zoomClips) {
      const tlStart = mapSourceToTimelineMs(project.videoSegments, clip.startMs);
      const tlEnd = mapSourceToTimelineMs(project.videoSegments, clip.endMs);
      const start = tlStart ?? Math.min(durationMs - 200, (clip.startMs / sourceDurationMs) * durationMs);
      const end = tlEnd ?? Math.min(durationMs, (clip.endMs / sourceDurationMs) * durationMs);
      if (end > start + 20) {
        out.push({ clip, tlStart: start, tlEnd: end });
      }
    }
    return out;
  }, [project.zoomClips, project.videoSegments, durationMs, sourceDurationMs]);

  // Map keystrokes onto timeline coordinates
  const mappedKeystrokes = useMemo(() => {
    return project.keystrokes
      .map((k) => {
        const s = mapSourceToTimelineMs(project.videoSegments, k.startMs);
        const e = mapSourceToTimelineMs(project.videoSegments, k.endMs);
        if (s === null && e === null) return null;
        const start = s ?? 0;
        const end = Math.max(start + 250, e ?? start + 900);
        return { clip: k, tlStart: start, tlEnd: Math.min(durationMs, end) };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [project.keystrokes, project.videoSegments, durationMs]);

  // Map captions onto edited timeline
  const remappedCaptions = useMemo(
    () => remapCaptionsForSegments(project.audio.captions, project.videoSegments),
    [project.audio.captions, project.videoSegments],
  );

  // Sample audio waveform across current edited timeline (so cutting silence visibly removes flatlines!)
  const sampledWaveform = useMemo(() => {
    const peaks = project.audio.waveformPeaks;
    const bars = 96;
    const out: Array<{ level: number; isSilent: boolean }> = [];
    for (let i = 0; i < bars; i++) {
      const tlMs = ((i + 0.5) / bars) * durationMs;
      const mapped = mapTimelineToSourceMs(project.videoSegments, tlMs);
      const srcMs = mapped ? mapped.sourceMs : tlMs;
      const idx =
        peaks.length > 0
          ? clamp(Math.floor((srcMs / sourceDurationMs) * peaks.length), 0, peaks.length - 1)
          : 0;
      const level = peaks.length > 0 ? peaks[idx]! : 0.25 + Math.abs(Math.sin(i * 0.4)) * 0.45;
      const isSilent =
        !project.audio.silenceCutEnabled &&
        project.audio.silenceRegions.some((r) => r.enabled && srcMs >= r.startMs && srcMs <= r.endMs);
      out.push({ level: clamp(level, 0.05, 1), isSilent });
    }
    return out;
  }, [
    project.audio.waveformPeaks,
    project.audio.silenceCutEnabled,
    project.audio.silenceRegions,
    project.videoSegments,
    durationMs,
    sourceDurationMs,
  ]);

  const scrubFromClientX = (clientX: number) => {
    const el = trackCanvasRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onSeek(Math.round(ratio * durationMs));
  };

  const startScrub = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const width = trackCanvasRef.current?.getBoundingClientRect().width ?? 600;
    dragRef.current = {
      kind: "scrub",
      startClientX: e.clientX,
      origStartMs: 0,
      origEndMs: 0,
      trackWidth: width,
    };
    scrubFromClientX(e.clientX);
  };

  const startZoomDrag = (
    e: React.PointerEvent<HTMLElement>,
    kind: "zoom-move" | "zoom-left" | "zoom-right",
    clip: ZoomClip,
  ) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectZoom(clip.id);
    onBeginDragCheckpoint();
    const width = trackCanvasRef.current?.getBoundingClientRect().width ?? 600;
    dragRef.current = {
      kind,
      clipId: clip.id,
      startClientX: e.clientX,
      origStartMs: clip.startMs,
      origEndMs: clip.endMs,
      trackWidth: width,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === "scrub") {
      scrubFromClientX(e.clientX);
      return;
    }
    if (!drag.clipId) return;
    const deltaPx = e.clientX - drag.startClientX;
    const deltaMs = Math.round((deltaPx / Math.max(1, drag.trackWidth)) * sourceDurationMs);
    const clipDur = drag.origEndMs - drag.origStartMs;

    if (drag.kind === "zoom-move") {
      const nextStart = clamp(drag.origStartMs + deltaMs, 0, Math.max(0, sourceDurationMs - clipDur));
      onMoveResizeZoom(drag.clipId, nextStart, nextStart + clipDur);
    } else if (drag.kind === "zoom-left") {
      const nextStart = clamp(drag.origStartMs + deltaMs, 0, drag.origEndMs - 250);
      onMoveResizeZoom(drag.clipId, nextStart, drag.origEndMs);
    } else if (drag.kind === "zoom-right") {
      const nextEnd = clamp(drag.origEndMs + deltaMs, drag.origStartMs + 250, sourceDurationMs);
      onMoveResizeZoom(drag.clipId, drag.origStartMs, nextEnd);
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  return (
    <section
      className={`timeline-dock${mobileHidden ? " mobile-hidden" : ""}`}
      aria-label="5-Track NLE Timeline"
      data-testid="nle-timeline"
    >
      <div className="timeline-header-strip">
        <span className="tabular">
          5-TRACK NLE · {project.videoSegments.length} {t.trackVideo} · {project.zoomClips.length}{" "}
          {t.trackZoom} · {project.keystrokes.length} {t.trackKeys}
        </span>
        <span className="shortcuts-hint">{t.shortcutsHint}</span>
      </div>

      <div className="timeline-body">
        <div className="track-labels">
          <div className="track-label-spacer">TIMECODE</div>
          <div className="track-label-row">
            <span style={{ display: "flex", alignItems: "center" }}>
              <span className="track-accent-bar" style={{ background: "#64748B" }} />
              {t.trackVideo}
            </span>
          </div>
          <div className="track-label-row">
            <span style={{ display: "flex", alignItems: "center" }}>
              <span className="track-accent-bar" style={{ background: "var(--cobalt)" }} />
              {t.trackZoom}
            </span>
          </div>
          <div className="track-label-row">
            <span style={{ display: "flex", alignItems: "center" }}>
              <span className="track-accent-bar" style={{ background: "var(--pip-slate)" }} />
              {t.trackWebcam}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              style={{ height: 20, padding: "0 4px", fontSize: 10 }}
              onClick={onToggleWebcam}
              title={t.pipEnable}
            >
              {project.webcam.enabled ? "ON" : "OFF"}
            </button>
          </div>
          <div className="track-label-row">
            <span style={{ display: "flex", alignItems: "center" }}>
              <span className="track-accent-bar" style={{ background: "var(--amber)" }} />
              {t.trackKeys}
            </span>
          </div>
          <div className="track-label-row">
            <span style={{ display: "flex", alignItems: "center" }}>
              <span className="track-accent-bar" style={{ background: "var(--emerald)" }} />
              {t.trackAudio}
            </span>
          </div>
        </div>

        <div className="track-scroll-area">
          <div className="track-canvas-inner" ref={trackCanvasRef}>
            {/* Time Ruler */}
            <div
              className="time-ruler"
              data-testid="time-ruler"
              onPointerDown={startScrub}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              {ticks.map((tick) => (
                <div key={tick.ms} className="ruler-tick" style={{ left: toPct(tick.ms) }}>
                  {tick.label}
                </div>
              ))}
            </div>

            {/* Track 1: Video Segments + Dead-Air Overlays */}
            <div className="track-lane" data-testid="track-video">
              {project.videoSegments.map((seg) => (
                <div
                  key={seg.id}
                  className={`video-seg-clip${selectedSegmentId === seg.id ? " selected" : ""}`}
                  style={{
                    left: toPct(seg.startMs),
                    width: toPct(seg.endMs - seg.startMs),
                  }}
                  onClick={() => onSelectSegment(seg.id)}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {seg.label || seg.id}
                    {seg.speed !== 1 ? ` · ${seg.speed}×` : ""}
                  </span>
                  <span className="tabular" style={{ color: "var(--ink-secondary)", fontSize: 10 }}>
                    {((seg.endMs - seg.startMs) / 1000).toFixed(1)}s
                  </span>
                  {selectedSegmentId === seg.id && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ height: 18, padding: "0 5px", fontSize: 9.5, marginLeft: 4 }}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onTrimSegment(seg.id, 0, -250);
                      }}
                      title="Trim -0.25s"
                    >
                      -0.25s
                    </button>
                  )}
                </div>
              ))}

              {!project.audio.silenceCutEnabled &&
                project.audio.silenceRegions
                  .filter((r) => r.enabled)
                  .map((region) => (
                    <div
                      key={region.id}
                      className="silence-hatch"
                      style={{
                        left: toPct(region.startMs),
                        width: toPct(region.endMs - region.startMs),
                      }}
                      title={`${t.deadAirLabel} (${((region.endMs - region.startMs) / 1000).toFixed(1)}s)`}
                    >
                      {t.deadAirLabel}
                    </div>
                  ))}
            </div>

            {/* Track 2: Zoom & Pan Keyframes */}
            <div className="track-lane" data-testid="track-zoom">
              {mappedZoomClips.map(({ clip, tlStart, tlEnd }) => (
                <div
                  key={clip.id}
                  className={`zoom-clip-bar${selectedZoomId === clip.id ? " selected" : ""}`}
                  style={{
                    left: toPct(tlStart),
                    width: `max(36px, ${toPct(tlEnd - tlStart)})`,
                  }}
                  data-testid={`zoom-clip-${clip.id}`}
                  onPointerDown={(e) => startZoomDrag(e, "zoom-move", clip)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  <span
                    className="clip-resize-handle left"
                    onPointerDown={(e) => startZoomDrag(e, "zoom-left", clip)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                  />
                  <span className="tabular">{clip.scale.toFixed(1)}×</span>
                  <span
                    style={{
                      opacity: 0.85,
                      fontWeight: 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {clip.label || clip.springPreset}
                  </span>
                  <span
                    className="clip-resize-handle right"
                    onPointerDown={(e) => startZoomDrag(e, "zoom-right", clip)}
                    onPointerMove={handlePointerMove}
                    onPointerUp={endDrag}
                  />
                </div>
              ))}
            </div>

            {/* Track 3: Webcam PiP */}
            <div className="track-lane" data-testid="track-webcam">
              <div
                className={`pip-lane-bar${project.webcam.enabled ? "" : " disabled"}`}
                onClick={onFocusPipTab}
              >
                <span>
                  PiP · {project.webcam.shape} · {project.webcam.corner}
                  {project.webcam.shrinkOnZoom ? " · Auto-Shrink" : ""}
                </span>
              </div>
            </div>

            {/* Track 4: Keystroke & Callout Badges */}
            <div className="track-lane" data-testid="track-keys">
              {mappedKeystrokes.map(({ clip, tlStart, tlEnd }) => (
                <div
                  key={clip.id}
                  className="keystroke-bar"
                  style={{
                    left: toPct(tlStart),
                    width: `max(34px, ${toPct(tlEnd - tlStart)})`,
                  }}
                  onClick={onFocusKeysTab}
                  title={clip.label}
                >
                  {clip.keys.join(" ") || clip.label}
                </div>
              ))}
            </div>

            {/* Track 5: Audio Waveform + Captions */}
            <div className="track-lane" data-testid="track-audio">
              <div className="waveform-bars">
                {sampledWaveform.map((bar, idx) => (
                  <div
                    key={idx}
                    className={`waveform-bar${bar.isSilent ? " silent" : ""}`}
                    style={{ height: `${Math.round(bar.level * 100)}%` }}
                  />
                ))}
              </div>
              <div className="caption-strip">
                {remappedCaptions.map((cap) => (
                  <div
                    key={cap.id}
                    className="caption-block"
                    style={{
                      left: toPct(cap.startMs),
                      width: toPct(cap.endMs - cap.startMs),
                    }}
                    title={cap.text}
                  >
                    {cap.text}
                  </div>
                ))}
              </div>
            </div>

            {/* Vermilion Playhead Needle */}
            <div className="playhead-line" style={{ left: toPct(playheadMs) }}>
              <div className="playhead-cap" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
