import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CameraTrackEvaluator,
  type RenderPreset,
  type ScreenForgeProject,
  buildFfmpegRenderPlan,
  exportFcpxml,
  exportShotManifest,
  exportSrt,
  exportVtt,
  getTimelineDurationMs,
  resolveOutputDimensions,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";
import { renderStageFrame } from "../canvas/stage-renderer.js";
import {
  type StudioHealth,
  type StudioRenderJob,
  apiSaveProject,
  apiStartRender,
  downloadBlob,
  downloadTextFile,
  subscribeRenderStream,
} from "../lib/studio-api.js";

interface ExportDrawerProps {
  locale: Locale;
  project: ScreenForgeProject;
  evaluator: CameraTrackEvaluator;
  health: StudioHealth;
  videoEl: HTMLVideoElement | null;
  webcamEl: HTMLVideoElement | null;
  wallpaperImg: HTMLImageElement | null;
  onClose: () => void;
}

const RENDER_PRESETS: Array<{ id: RenderPreset; label: string; fps: number }> = [
  { id: "1080p", label: "1080p MP4", fps: 60 },
  { id: "4k", label: "4K 60fps MP4", fps: 60 },
  { id: "webm", label: "VP9 WebM", fps: 60 },
  { id: "gif", label: "2-Pass GIF", fps: 15 },
];

export function ExportDrawer({
  locale,
  project,
  evaluator,
  health,
  videoEl,
  webcamEl,
  wallpaperImg,
  onClose,
}: ExportDrawerProps) {
  const t = MESSAGES[locale];
  const [preset, setPreset] = useState<RenderPreset>("4k");
  const [fps, setFps] = useState<number>(60);
  const [copied, setCopied] = useState(false);
  const [showFiltergraph, setShowFiltergraph] = useState(false);
  const [webmBusy, setWebmBusy] = useState(false);
  const [webmProgress, setWebmProgress] = useState(0);
  const [webmError, setWebmError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<StudioRenderJob | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      unsubRef.current?.();
    };
  }, []);

  const plan = useMemo(
    () =>
      buildFfmpegRenderPlan(project, {
        preset,
        fps,
        useSyntheticInput: Boolean(project.source.syntheticDemo),
      }),
    [project, preset, fps],
  );

  const handleSelectPreset = (nextPreset: RenderPreset, defaultFps: number) => {
    setPreset(nextPreset);
    setFps(defaultFps);
  };

  // 100% Offline Browser WebM Render via Canvas2D + MediaRecorder
  const handleBrowserWebmExport = async () => {
    setWebmError(null);
    if (typeof MediaRecorder === "undefined") {
      setWebmError("MediaRecorder is not supported in this browser.");
      return;
    }
    setWebmBusy(true);
    setWebmProgress(1);

    try {
      const dim = resolveOutputDimensions(project.stage.aspectRatio, "1080p");
      const scale = Math.min(1, 1280 / Math.max(dim.width, dim.height));
      const outW = Math.round((dim.width * scale) / 2) * 2;
      const outH = Math.round((dim.height * scale) / 2) * 2;

      const offscreen = document.createElement("canvas");
      offscreen.width = outW;
      offscreen.height = outH;
      const ctx = offscreen.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D context unavailable.");

      const exportFps = 30;
      const stream = offscreen.captureStream(exportFps);
      const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise<Blob>((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: "video/webm" }));
      });

      recorder.start(200);
      const durationMs = getTimelineDurationMs(project);
      const stepMs = 1000 / exportFps;
      const totalFrames = Math.max(1, Math.ceil(durationMs / stepMs));

      for (let i = 0; i < totalFrames; i++) {
        const tlMs = Math.min(durationMs, i * stepMs);
        const frame = evaluator.at(tlMs);
        renderStageFrame(ctx, project, frame, outW, outH, { videoEl, webcamEl, wallpaperImg });
        if (i % 5 === 0) {
          setWebmProgress(Math.min(99, Math.round((i / totalFrames) * 100)));
        }
        await new Promise((r) => window.setTimeout(r, Math.round(stepMs * 0.55)));
      }

      recorder.stop();
      const blob = await donePromise;
      setWebmProgress(100);
      downloadBlob(`${project.id}-master.webm`, blob);
    } catch (err) {
      setWebmError((err as Error).message || "WebM export failed.");
    } finally {
      setWebmBusy(false);
    }
  };

  // Real Local FFmpeg Render via `screenforge studio` REST + SSE
  const handleLocalFfmpegRender = async () => {
    setRenderError(null);
    unsubRef.current?.();
    try {
      await apiSaveProject(project);
      const { job } = await apiStartRender(project.id, {
        preset,
        fps,
        useSyntheticInput: Boolean(project.source.syntheticDemo),
      });
      setActiveJob(job);
      unsubRef.current = subscribeRenderStream(job.id, {
        onProgress: (j) => setActiveJob(j),
        onDone: (j) => setActiveJob(j),
        onError: (msg, j) => {
          if (j) setActiveJob(j);
          setRenderError(msg);
        },
      });
    } catch (err) {
      setRenderError((err as Error).message);
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(plan.cliCommand);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // clipboard restricted
    }
  };

  const isLocalStudio = health.mode === "local-studio";

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t.exportDrawerTitle}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drawer-panel" data-testid="export-drawer">
        <div className="drawer-header">
          <strong style={{ fontSize: 14 }}>{t.exportDrawerTitle}</strong>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            {t.close}
          </button>
        </div>

        <div className="drawer-body">
          {/* 1. Offline Browser WebM Export */}
          <div className="card-block">
            <div className="section-label">
              <span>{t.browserWebmTitle}</span>
              <span className="tabular" style={{ color: "var(--emerald)" }}>
                100% Offline
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>{t.browserWebmDesc}</p>
            {webmBusy && (
              <div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${webmProgress}%` }} />
                </div>
                <div className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)", marginTop: 4 }}>
                  {t.renderingWebm} {webmProgress}%
                </div>
              </div>
            )}
            {webmError && <div style={{ color: "#FF8A75", fontSize: 11.5 }}>{webmError}</div>}
            <button
              type="button"
              className="btn btn-primary"
              disabled={webmBusy}
              onClick={() => void handleBrowserWebmExport()}
              data-testid="export-webm-btn"
            >
              {webmBusy ? `${t.renderingWebm} ${webmProgress}%` : t.exportWebmBtn}
            </button>
          </div>

          {/* 2. Local FFmpeg 4K / 2-Pass GIF Queue */}
          <div className="card-block">
            <div className="section-label">
              <span>{t.ffmpegTitle}</span>
              <span className="tabular" style={{ color: isLocalStudio ? "var(--emerald)" : "var(--amber)" }}>
                {plan.width}×{plan.height} · {plan.fps}fps
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>
              {isLocalStudio ? t.ffmpegConnectedDesc : t.ffmpegOfflineDesc}
            </p>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {RENDER_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`btn btn-sm${preset === p.id ? " btn-cobalt" : ""}`}
                  onClick={() => handleSelectPreset(p.id, p.fps)}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {isLocalStudio ? (
              <>
                <button
                  type="button"
                  className="btn btn-emerald"
                  onClick={() => void handleLocalFfmpegRender()}
                  disabled={activeJob?.status === "running" || activeJob?.status === "queued"}
                  data-testid="ffmpeg-render-btn"
                >
                  {activeJob?.status === "running"
                    ? `${activeJob.passName ?? "FFmpeg"} · ${activeJob.progress}%`
                    : t.renderNowBtn}
                </button>

                {activeJob && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="progress-track">
                      <div
                        className={`progress-fill${activeJob.status === "completed" ? " done" : ""}`}
                        style={{ width: `${activeJob.progress}%` }}
                      />
                    </div>
                    <div
                      className="tabular"
                      style={{ fontSize: 11, color: "var(--ink-secondary)", display: "flex", justifyContent: "space-between" }}
                    >
                      <span>{activeJob.status.toUpperCase()}</span>
                      <span>{activeJob.progress}%</span>
                    </div>
                    {activeJob.status === "completed" && (
                      <a
                        href={`/api/renders/${encodeURIComponent(activeJob.id)}/download`}
                        className="btn btn-emerald"
                        style={{ textDecoration: "none" }}
                      >
                        ↓ {t.downloadArtifact}
                      </a>
                    )}
                  </div>
                )}
                {renderError && <div style={{ color: "#FF8A75", fontSize: 11.5 }}>{renderError}</div>}
              </>
            ) : (
              <>
                <div className="code-box">{plan.cliCommand}</div>
                <button type="button" className="btn btn-sm" onClick={() => void handleCopyCommand()}>
                  {copied ? t.copied : t.copyCommand}
                </button>
              </>
            )}

            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setShowFiltergraph((v) => !v)}
            >
              {showFiltergraph ? "▾" : "▸"} {t.showFiltergraph} ({plan.cameraKnotCount} knots)
            </button>
            {showFiltergraph && (
              <div className="code-box" style={{ maxHeight: 140 }}>
                {plan.passes.map((p) => `[${p.name}]\n${p.filterComplex}`).join("\n\n")}
              </div>
            )}
          </div>

          {/* 3. Pro NLE & Ecosystem Exporters */}
          <div className="card-block">
            <div className="section-label">{t.nleExportsTitle}</div>

            <button
              type="button"
              className="btn"
              style={{ justifyContent: "space-between" }}
              onClick={() => {
                const xml = exportFcpxml(project, { fps: project.source.fps });
                downloadTextFile(`${project.id}.fcpxml`, xml, "application/xml;charset=utf-8");
              }}
              data-testid="export-fcpxml-btn"
            >
              <span>{t.exportFcpxml}</span>
              <span className="tabular" style={{ color: "var(--ink-muted)" }}>.fcpxml</span>
            </button>

            <button
              type="button"
              className="btn"
              style={{ justifyContent: "space-between" }}
              onClick={() => {
                const manifest = exportShotManifest(project);
                downloadTextFile(
                  `${project.id}.shot-manifest.json`,
                  `${JSON.stringify(manifest, null, 2)}\n`,
                  "application/json;charset=utf-8",
                );
              }}
              data-testid="export-manifest-btn"
            >
              <span>{t.exportManifest}</span>
              <span className="tabular" style={{ color: "var(--ink-muted)" }}>.json</span>
            </button>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const srt = exportSrt(project.audio.captions, project.videoSegments);
                  downloadTextFile(`${project.id}.srt`, srt, "text/plain;charset=utf-8");
                }}
              >
                {t.exportSrt}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  const vtt = exportVtt(project.audio.captions, project.videoSegments);
                  downloadTextFile(`${project.id}.vtt`, vtt, "text/vtt;charset=utf-8");
                }}
              >
                {t.exportVtt}
              </button>
            </div>

            <button
              type="button"
              className="btn btn-cobalt"
              style={{ justifyContent: "space-between" }}
              onClick={() => {
                downloadTextFile(
                  `${project.id}.sforge.json`,
                  `${JSON.stringify(project, null, 2)}\n`,
                  "application/json;charset=utf-8",
                );
              }}
              data-testid="save-project-btn"
            >
              <span>{t.saveProject}</span>
              <span className="tabular">.sforge.json</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
