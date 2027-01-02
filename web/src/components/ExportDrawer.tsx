import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CameraTrackEvaluator,
  type AudioMastering,
  type EncoderPreference,
  type RenderPreset,
  type ScreenForgeProject,
  buildFfmpegRenderPlan,
  exportCutStudioOverlay,
  exportFcpxml,
  exportShotManifest,
  exportSrt,
  exportVtt,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";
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
  audioUrl?: string | null;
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
  audioUrl = null,
  wallpaperImg,
  onClose,
}: ExportDrawerProps) {
  const t = MESSAGES[locale];
  const [preset, setPreset] = useState<RenderPreset>("4k");
  const [fps, setFps] = useState<number>(60);
  const zh = locale === "zh";
  const [encoder, setEncoder] = useState<EncoderPreference>("auto");
  const [audioMastering, setAudioMastering] = useState<AudioMastering>("off");
  const [copied, setCopied] = useState(false);
  const [showFiltergraph, setShowFiltergraph] = useState(false);
  const [webmBusy, setWebmBusy] = useState(false);
  const [webmProgress, setWebmProgress] = useState(0);
  const [webmError, setWebmError] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<StudioRenderJob | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const exportAbort = useRef<AbortController | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      exportAbort.current?.abort();
      unsubRef.current?.();
    };
  }, []);

  const plan = useMemo(
    () =>
      buildFfmpegRenderPlan(project, {
        preset,
        fps,
        encoder,
        audioMastering,
        hasAudio: Boolean(project.source.assets?.video?.probe.hasAudio || project.audio.sourcePath),
        useSyntheticInput: project.source.syntheticDemo === true && !project.source.videoPath && !project.source.assetId,
      }),
    [project, preset, fps, encoder, audioMastering],
  );

  const handleSelectPreset = (nextPreset: RenderPreset, defaultFps: number) => {
    setPreset(nextPreset);
    setFps(defaultFps);
  };

  const handleBrowserWebmExport = async () => {
    const controller = new AbortController();
    exportAbort.current = controller;
    setWebmError(null);
    setWebmBusy(true);
    setWebmProgress(1);
    try {
      const { renderBrowserWebM } = await import("../lib/browser-media.js");
      const blob = await renderBrowserWebM(project, evaluator, {
        videoEl, webcamEl, audioUrl, wallpaperImg,
      }, setWebmProgress, controller.signal);
      controller.signal.throwIfAborted();
      downloadBlob(`${project.id}-preview.webm`, blob);
      setWebmProgress(100);
    } catch (err) {
      if (!controller.signal.aborted) setWebmError((err as Error).message || "WebM export failed.");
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
        encoder,
        audioMastering,
        useSyntheticInput: project.source.syntheticDemo === true && !project.source.videoPath && !project.source.assetId,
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
          {!!project.redactionMasks?.length && (
            <div className="card-block mask-guidance" role="note" data-testid="mask-export-note">
              {locale === "zh"
                ? "遮挡会写入渲染成片。原片、工程和剪辑清单仍可包含未遮挡内容。分享前请另查字幕、快捷键、摄像头和声音。"
                : "Masks are baked into rendered video. Original media, project files and edit lists can expose the source. Review captions, shortcuts, webcam and audio separately."}
            </div>
          )}
          {/* 1. Offline Browser WebM Export */}
          <div className="card-block">
            <div className="section-label">
              <span>{t.browserWebmTitle}</span>
              <span className="tabular" style={{ color: "var(--emerald)" }}>
                720p · 30 fps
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

            {preset !== "gif" && <div className="mastering-options">
              {preset !== "webm" && <label>{zh ? "视频编码" : "H.264 encoder"}
                <select value={encoder} onChange={e => setEncoder(e.target.value as EncoderPreference)}>
                  <option value="auto">{zh ? "自动" : "Auto"}</option>
                  <option value="hardware">{zh ? "硬件优先" : "Prefer hardware"}</option>
                  <option value="software">{zh ? "软件" : "Software"} · libx264</option>
                </select>
              </label>}
              <label>{zh ? "人声母带" : "Voice mastering"}
                <select value={audioMastering} onChange={e => setAudioMastering(e.target.value as AudioMastering)}>
                  <option value="off">{zh ? "关闭" : "Off"}</option>
                  <option value="podcast-16lufs">{zh ? "播客" : "Podcast"} · −16 LUFS</option>
                  <option value="clean-voice">{zh ? "降噪" : "Clean voice"} · −16 LUFS</option>
                </select>
              </label>
            </div>}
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
                    {activeJob.encoder && <div className="tabular" data-testid="render-receipt">
                      {activeJob.encoder}{activeJob.encoderFallback && (zh ? " · 已回退到软件编码" : " · Software fallback")}
                      {activeJob.audioMastering !== "off" && ` · ${activeJob.audioMastering}`}
                    </div>}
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

            <button
              type="button"
              className="btn"
              style={{ justifyContent: "space-between" }}
              onClick={() => {
                const overlay = exportCutStudioOverlay(project, { fps: project.source.fps });
                downloadTextFile(
                  `${project.id}.cutstudio.overlay.v1.json`,
                  `${JSON.stringify(overlay, null, 2)}\n`,
                  "application/json;charset=utf-8",
                );
              }}
              data-testid="export-cutstudio-btn"
            >
              <span>{t.exportCutstudio}</span>
              <span className="tabular" style={{ color: "var(--ink-muted)" }}>V2 .json</span>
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
