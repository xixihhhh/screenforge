import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AspectRatio,
  type MediaKind,
  type PageTelemetry,
  importPageTelemetry,
  parsePageTelemetry,
  mapSourceToTimelineMs,
  type RedactionMask,
  mapTimelineToSourceMs,
  type ProjectSummary,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
  createCameraEvaluator,
  createDemoProject,
  getTimelineDurationMs,
  normalizeProject,
} from "../../src/browser-engine.js";
import { type Locale, MESSAGES, detectInitialLocale } from "./i18n.js";
import {
  addCalloutAtPlayhead,
  addZoomClipAtPlayhead,
  applyStudioPresentationEdit,
  clampPlayhead,
  commitProjectEdit,
  createHistoryState,
  deleteKeystrokeClip,
  deleteSegmentById,
  deleteZoomClip,
  pushUndoCheckpoint,
  redoHistory,
  replaceProjectLive,
  rerunAutoZoomEdit,
  setSegmentSpeed,
  splitAtPlayhead,
  toggleSilenceCutEdit,
  trimSegmentById,
  undoHistory,
  updateStageStyle,
  updateWebcamTrack,
  updateZoomClip,
} from "./lib/editor-state.js";
import {
  type StudioHealth,
  apiCreateDemoProject,
  apiOpenProject,
  apiMediaUrl,
  apiUploadMedia,
  apiListProjects,
  apiSaveProject,
  probeStudioHealth,
} from "./lib/studio-api.js";
import { CaptureModal, videoImport, type ImportedCapturePayload } from "./components/CaptureModal.js";
import { CinemaStage } from "./components/CinemaStage.js";
import { ExportDrawer } from "./components/ExportDrawer.js";
import { Inspector, type InspectorTabId } from "./components/Inspector.js";
import { Timeline } from "./components/Timeline.js";
import { TopBar } from "./components/TopBar.js";
import { WebViewGuard } from "./components/WebViewGuard.js";

type MobilePane = "timeline" | "stage" | "zoom" | "pip";

export function App() {
  const [locale, setLocale] = useState<Locale>(() => detectInitialLocale());
  const [history, setHistory] = useState(() => createHistoryState(createDemoProject()));
  const project = history.present;

  // Start at 3.12s (mid-Command Palette spring zoom with active vermilion click ripple & ⌘K HUD)
  // so visitors see an iconic crisp Screen Studio frame immediately, and Space plays seamlessly!
  const [playheadMs, setPlayheadMs] = useState<number>(3120);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [selectedZoomId, setSelectedZoomId] = useState<string | null>(
    () => project.zoomClips[0]?.id ?? null,
  );
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(
    () => project.videoSegments[0]?.id ?? null,
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>("stage");
  const [mobilePane, setMobilePane] = useState<MobilePane>("timeline");
  const [maskTool, setMaskTool] = useState<{ moveId?: string } | null>(null);
  const selectingMask = Boolean(maskTool);
  const movingMaskId = maskTool?.moveId ?? null;
  const [showCaptureModal, setShowCaptureModal] = useState(false);
  const [showExportDrawer, setShowExportDrawer] = useState(false);

  const [health, setHealth] = useState<StudioHealth>({
    ok: true,
    name: "screenforge",
    version: SCREENFORGE_VERSION,
    mode: "browser-offline",
    ffmpegAvailable: false,
  });
  const [projectsList, setProjectsList] = useState<ProjectSummary[]>([]);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  // Local media elements (for recorded/imported screen video, webcam PiP, custom wallpaper)
  const [localUrls, setLocalUrls] = useState<Partial<Record<MediaKind, string>>>({});
  const [missing, setMissing] = useState<MediaKind[]>([]);
  const [mediaError, setMediaError] = useState("");
  const [ready, setReady] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [webcamEl, setWebcamEl] = useState<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const mediaUrl = (kind: MediaKind) => {
    if (missing.includes(kind)) return null;
    const id = project.source.assets?.[kind]?.assetId;
    return id && health.mode === "local-studio" ? apiMediaUrl(project.id, kind, id) : localUrls[kind] ?? null;
  };
  const videoUrl = mediaUrl("video");
  const webcamUrl = mediaUrl("webcam");
  const audioUrl = mediaUrl("audio");
  const [wallpaperImg, setWallpaperImg] = useState<HTMLImageElement | null>(null);
  const playheadRef = useRef<number>(playheadMs);
  playheadRef.current = playheadMs;

  const durationMs = getTimelineDurationMs(project);

  // Precompute 60fps deterministic 2nd-order spring physics evaluator whenever project edits occur
  const evaluator = useMemo(() => createCameraEvaluator(project, 60), [project]);

  // Keep playhead within bounds when silence cut trims duration
  useEffect(() => {
    if (playheadRef.current > durationMs) {
      setPlayheadMs(durationMs);
    }
  }, [durationMs]);

  const openProject = useCallback((loaded: ScreenForgeProject, missingMedia: MediaKind[] = [],
    urls: Partial<Record<MediaKind, string>> = {}) => {
    setIsPlaying(false);
    setMediaError("");
    setMaskTool(null);
    setLocalUrls(urls);
    setMissing(missingMedia);
    setHistory(createHistoryState(loaded));
    setSelectedZoomId(loaded.zoomClips[0]?.id ?? null);
    setSelectedSegmentId(loaded.videoSegments[0]?.id ?? null);
    setPlayheadMs(loaded.source.syntheticDemo ? Math.min(2650, getTimelineDurationMs(loaded)) : 0);
  }, []);

  useEffect(() => () => { if (localUrls.video) URL.revokeObjectURL(localUrls.video); }, [localUrls.video]);
  useEffect(() => () => { if (localUrls.webcam) URL.revokeObjectURL(localUrls.webcam); }, [localUrls.webcam]);
  useEffect(() => () => { if (localUrls.audio) URL.revokeObjectURL(localUrls.audio); }, [localUrls.audio]);

  // Probe local `screenforge studio` server via `./api/health` (zero 404 console error!)
  useEffect(() => {
    let active = true;
    void probeStudioHealth().then(async (h) => {
      if (!active) return;
      setHealth(h);
      if (h.mode === "local-studio") {
        try {
          const list = await apiListProjects();
          if (!active) return;
          setProjectsList(list);
          if (list.length > 0) {
            const current = await apiOpenProject(list[0]!.id);
            if (!active) return;
            openProject(current.project, current.missingMedia);
          }
        } catch {
          setMediaError("Could not open the saved project. Reload Studio to try again.");
          return;
        }
      }
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Debounced auto-save to SQLite when connected to `screenforge studio`
  useEffect(() => {
    if (!ready || attaching || health.mode !== "local-studio") return;
    const timer = window.setTimeout(() => {
      void apiSaveProject(project)
        .then(() => {
          setSyncNotice(MESSAGES[locale].savedToSqlite);
          window.setTimeout(() => setSyncNotice(null), 1600);
          return apiListProjects();
        })
        .then((list) => setProjectsList(list))
        .catch(() => {
          setSyncNotice(locale === "zh" ? "保存失败" : "Save failed");
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [project, health.mode, locale, ready, attaching]);

  const handleLoadedCapture = useCallback(async ({ project: incoming, files }: ImportedCapturePayload) => {
    setIsPlaying(false);
    setAttaching(true);
    try {
      if (health.mode === "local-studio") {
        await apiSaveProject(incoming);
        for (const kind of ["video", "webcam", "audio"] as const) {
          const blob = files?.[kind];
          if (blob) await apiUploadMedia(incoming.id, kind, blob);
        }
        const current = await apiOpenProject(incoming.id);
        openProject(current.project, current.missingMedia);
        setProjectsList(await apiListProjects());
      } else {
        const urls = incoming.id === project.id ? { ...localUrls } : {};
        const needs: MediaKind[] = [];
        for (const kind of ["video", "webcam", "audio"] as const) {
          const file = files?.[kind];
          if (file) urls[kind] = URL.createObjectURL(file);
        }
        const { source } = incoming;
        if (!urls.video && (!source.syntheticDemo || source.videoPath || source.assetId)) needs.push("video");
        if (!urls.webcam && (source.webcamPath || source.webcamAssetId)) needs.push("webcam");
        if (!urls.audio && (source.audioPath || source.audioAssetId || incoming.audio.sourcePath)) needs.push("audio");
        openProject(incoming, needs, urls);
      }
    } finally {
      setAttaching(false);
    }
  }, [health.mode, localUrls, project.id, openProject]);

  const applyTelemetry = useCallback((track: PageTelemetry, offsetMs: number) => {
    const edited = importPageTelemetry(project, track, offsetMs);
    setHistory(h => commitProjectEdit(h, () => edited));
    setMaskTool(null);
    setIsPlaying(false);
    setSelectedZoomId(edited.zoomClips[0]?.id ?? null);
    const click = edited.cursorTrack.events.find(event => event.kind === "click");
    if (click) setPlayheadMs(mapSourceToTimelineMs(edited.videoSegments, click.tMs) ?? 0);
  }, [project]);

  // PWA file launches use the same media path as the import dialog.
  useEffect(() => {
    if (!ready) return;
    const win = window as Window & {
      launchQueue?: { setConsumer: (cb: (params: { files?: Array<{ getFile: () => Promise<File> }> }) => void) => void };
    };
    win.launchQueue?.setConsumer((params) => {
      const handle = params.files?.[0];
      if (!handle) return;
      void handle.getFile().then(async (file) => {
        if (file.name.endsWith(".json")) {
          const raw = JSON.parse(await file.text());
          if (raw?.format === "sforge-telemetry" || file.name.endsWith(".sforge-telemetry.json")) {
            applyTelemetry(parsePageTelemetry(raw), 0);
          } else await handleLoadedCapture({ project: normalizeProject(raw) });
        } else if (file.type.startsWith("video/")) {
          await handleLoadedCapture(await videoImport(file));
        }
      }).catch((err) => setMediaError(err.message));
    });
  }, [ready, handleLoadedCapture, applyTelemetry]);

  useEffect(() => {
    const url = project.stage.customWallpaperUrl;
    setWallpaperImg(null);
    if (!url?.startsWith("data:image/")) return;
    const img = new Image();
    img.onload = () => setWallpaperImg(img);
    img.src = url;
    return () => { img.onload = null; };
  }, [project.stage.customWallpaperUrl]);

  useEffect(() => {
    const frame = mapTimelineToSourceMs(project.videoSegments, playheadMs);
    if (!frame) return;
    const muted = project.audio.muted || frame.muted;
    for (const el of [videoEl, webcamEl, audioRef.current]) {
      if (!el) continue;
      el.muted = muted || playbackRate < 0 || el === webcamEl || (el === videoEl && Boolean(audioUrl));
      el.volume = Math.min(1, project.audio.volume);
      el.playbackRate = Math.min(16, Math.max(0.25, Math.abs(playbackRate) * frame.speed));
      const seconds = frame.sourceMs / 1000;
      if (el.readyState >= 1 && Math.abs(el.currentTime - seconds) > (isPlaying && playbackRate > 0 ? 0.09 : 0.002)) {
        el.currentTime = seconds;
      }
    }
  }, [project, playheadMs, isPlaying, playbackRate, videoEl, webcamEl, audioUrl]);

  // 60fps Cinema Playback Loop
  useEffect(() => {
    for (const el of [videoEl, webcamEl, audioRef.current]) {
      if (!el) continue;
      if (!isPlaying || playbackRate <= 0) el.pause();
      else void el.play().catch(() => {});
    }
    if (!isPlaying) return;

    let rafId = 0;
    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(80, now - lastTs);
      lastTs = now;
      setPlayheadMs((prev) => {
        let next = prev + dt * playbackRate;
        if (next >= durationMs) {
          next = 0;
        } else if (next < 0) {
          next = durationMs;
        }
        return next;
      });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, playbackRate, durationMs, videoEl, webcamEl, audioUrl]);

  const handleToggleLocale = () => {
    setLocale((prev) => {
      const next: Locale = prev === "en" ? "zh" : "en";
      try {
        window.localStorage.setItem("screenforge.locale", next);
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleSplit = useCallback(() => {
    setHistory((h) => commitProjectEdit(h, (p) => splitAtPlayhead(p, playheadRef.current)));
  }, []);

  const handleAddZoom = useCallback(() => {
    setHistory((h) => {
      const res = addZoomClipAtPlayhead(h.present, playheadRef.current);
      setSelectedZoomId(res.createdId);
      setInspectorTab("zoom");
      return commitProjectEdit(h, () => res.project);
    });
  }, []);

  const handleToggleSilenceCut = useCallback(() => {
    setHistory((h) => commitProjectEdit(h, (p) => toggleSilenceCutEdit(p)));
  }, []);

  const handleRerunAutoZoom = useCallback(() => {
    setHistory((h) => commitProjectEdit(h, (p) => rerunAutoZoomEdit(p)));
  }, []);

  // Global NLE Keyboard Shortcuts (`Space`, `J/K/L`, `S`, `Z`, `⌘Z`, `⇧⌘Z`, `Delete`, `←/→`)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showCaptureModal || showExportDrawer) return;
      if (selectingMask) {
        if (e.key === "Escape") setMaskTool(null);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          setHistory((h) => redoHistory(h));
        } else {
          setHistory((h) => undoHistory(h));
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        setHistory((h) => redoHistory(h));
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsPlaying(false);
        setPlaybackRate(1);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        setPlaybackRate((r) => (r >= 2 ? 1 : r < 1 ? 1 : 2));
        setIsPlaying(true);
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        setPlaybackRate(-1);
        setIsPlaying(true);
      } else if (e.key.toLowerCase() === "s" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        handleSplit();
      } else if (e.key.toLowerCase() === "z" && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        handleAddZoom();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlayheadMs((ms) => clampPlayhead(project, ms - (e.shiftKey ? 1000 : 100)));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlayheadMs((ms) => clampPlayhead(project, ms + (e.shiftKey ? 1000 : 100)));
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedZoomId) {
        e.preventDefault();
        setHistory((h) => commitProjectEdit(h, (p) => deleteZoomClip(p, selectedZoomId)));
        setSelectedZoomId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSplit, handleAddZoom, project, selectedZoomId, showCaptureModal, showExportDrawer, selectingMask]);

  const handleUploadWallpaper = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      setHistory((h) => commitProjectEdit(h, (p) =>
        updateStageStyle(p, { wallpaperPreset: "custom", customWallpaperUrl: url })));
    };
    reader.readAsDataURL(file);
  };

  const handleSelectProject = async (id: string) => {
    try {
      if (ready && !attaching) await apiSaveProject(project);
      const current = await apiOpenProject(id);
      openProject(current.project, current.missingMedia);
    } catch (err) {
      setMediaError((err as Error).message);
    }
  };

  const handleCreateNewProject = async () => {
    try {
      const created = await apiCreateDemoProject(`Demo ${projectsList.length + 1}`);
      const list = await apiListProjects();
      setProjectsList(list);
      openProject(created);
    } catch {
      // ignore
    }
  };

  const changeMasks = (redactionMasks: RedactionMask[]) => {
    setMaskTool(null);
    setHistory(h => commitProjectEdit(h, p => ({ ...p, redactionMasks })));
  };

  const handleMobileTab = (pane: MobilePane) => {
    if (pane !== "stage") setMaskTool(null);
    setMobilePane(pane);
    if (pane === "stage") setInspectorTab("stage");
    if (pane === "zoom") setInspectorTab("zoom");
    if (pane === "pip") setInspectorTab("pip");
  };

  const t = MESSAGES[locale];

  return (
    <div className="studio-shell">
      <WebViewGuard locale={locale} />

      {/* Hidden backing video elements for real local/recorded multi-track playback */}
      {videoUrl && (
        <video
          key={videoUrl} ref={setVideoEl}
          src={videoUrl}
          playsInline
          muted={project.audio.muted}
          style={{ display: "none" }}
        />
      )}
      {webcamUrl && (
        <video key={webcamUrl} ref={setWebcamEl} src={webcamUrl} playsInline muted style={{ display: "none" }} />
      )}

      {audioUrl && <audio key={audioUrl} ref={audioRef} src={audioUrl} preload="auto" />}
      {(missing.length > 0 || mediaError) && (
        <div className="media-relink" role="alert">
          {mediaError && <span>{mediaError}</span>}
          {missing.map((kind) => (
            <label className="btn btn-sm" key={kind}>
              {locale === "zh" ? "找不到素材，重新选择" + ({video:"录屏",webcam:"摄像头录像",audio:"音频"})[kind]
                : "Missing media · Relink " + kind}
              <input type="file" hidden disabled={attaching} data-testid={`relink-${kind}`}
                accept={kind === "audio" ? "audio/*" : "video/mp4,video/webm"}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void handleLoadedCapture({ project, files: { [kind]: file } })
                    .catch((err) => setMediaError(err.message));
                }} />
            </label>
          ))}
        </div>
      )}

      <TopBar
        locale={locale}
        onToggleLocale={handleToggleLocale}
        health={health}
        projectId={project.id}
        projectName={project.name}
        projects={projectsList}
        onSelectProject={(id) => void handleSelectProject(id)}
        onCreateNewProject={() => void handleCreateNewProject()}
        aspectRatio={project.stage.aspectRatio}
        onChangeAspectRatio={(ratio: AspectRatio) =>
          setHistory((h) => commitProjectEdit(h, (p) => updateStageStyle(p, { aspectRatio: ratio })))
        }
        onOpenCapture={() => { setIsPlaying(false); setShowCaptureModal(true); }}
        onOpenExport={() => { setIsPlaying(false); setShowExportDrawer(true); }}
        syncNotice={syncNotice}
      />

      <main className="workspace-main">
        <CinemaStage
          locale={locale}
          project={project}
          evaluator={evaluator}
          playheadMs={playheadMs}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          videoEl={videoEl}
          webcamEl={webcamEl}
          wallpaperImg={wallpaperImg}
          selectedZoomId={selectedZoomId}
          selectingMask={selectingMask}
          movingMaskId={movingMaskId}
          onAddMask={mask => changeMasks(movingMaskId
            ? (project.redactionMasks ?? []).map(m => m.id === movingMaskId ? mask : m)
            : [...(project.redactionMasks ?? []), mask])}
          onTogglePlay={() => { setMaskTool(null); setIsPlaying((v) => !v); }}
          onSeek={(ms) => setPlayheadMs(clampPlayhead(project, ms))}
          onChangeRate={(rate) => setPlaybackRate(rate)}
          onSplit={handleSplit}
          onAddZoom={handleAddZoom}
          onToggleSilenceCut={handleToggleSilenceCut}
          onRerunAutoZoom={handleRerunAutoZoom}
          onUndo={() => setHistory((h) => undoHistory(h))}
          onRedo={() => setHistory((h) => redoHistory(h))}
          onStageClickFocus={(focusX, focusY) => {
            if (!selectedZoomId) return;
            setHistory((h) =>
              commitProjectEdit(h, (p) => updateZoomClip(p, selectedZoomId, { focusX, focusY })),
            );
          }}
        />

        <Inspector
          locale={locale}
          project={project}
          activeTab={inspectorTab}
          selectedZoomId={selectedZoomId}
          selectedSegmentId={selectedSegmentId}
          mobileHidden={mobilePane === "timeline"}
          selectingMask={selectingMask}
          playheadMs={playheadMs}
          movingMaskId={movingMaskId}
          onMaskPreview={(ms, moveId) => {
            setIsPlaying(false);
            setPlayheadMs(ms);
            setMaskTool(moveId ? { moveId } : null);
          }}
          onToggleMask={() => { setIsPlaying(false); setMaskTool(active => active && !active.moveId ? null : {}); }}
          onMasksChange={changeMasks}
          onChangeTab={tab => { setMaskTool(null); setInspectorTab(tab); }}
          onUpdateStage={(patch) =>
            setHistory((h) => commitProjectEdit(h, (p) => updateStageStyle(p, patch)))
          }
          onApplyPresentation={(patch) =>
            setHistory((h) => commitProjectEdit(h, (p) => applyStudioPresentationEdit(p, patch)))
          }
          onUploadWallpaper={handleUploadWallpaper}
          onSelectZoom={(id) => {
            setSelectedZoomId(id);
            const found = project.zoomClips.find((z) => z.id === id);
            if (found) setPlayheadMs(clampPlayhead(project, (found.startMs + found.endMs) / 2));
          }}
          onUpdateZoom={(id, patch) =>
            setHistory((h) => commitProjectEdit(h, (p) => updateZoomClip(p, id, patch)))
          }
          onDeleteZoom={(id) => {
            setHistory((h) => commitProjectEdit(h, (p) => deleteZoomClip(p, id)));
            setSelectedZoomId(null);
          }}
          onAddZoom={handleAddZoom}
          onUpdateWebcam={(patch) =>
            setHistory((h) => commitProjectEdit(h, (p) => updateWebcamTrack(p, patch)))
          }
          onAddCallout={(keys = ["⌘", "K"], label = "Shortcut") => {
            setIsPlaying(false);
            setHistory((h) =>
              commitProjectEdit(h, (p) => addCalloutAtPlayhead(p, playheadRef.current, keys, label)),
            );
            setPlayheadMs((ms) => clampPlayhead(project, ms + 220));
          }}
          onPreviewKeystroke={(sourceMs) => {
            setIsPlaying(false);
            const tl = mapSourceToTimelineMs(project.videoSegments, sourceMs);
            setPlayheadMs(clampPlayhead(project, tl ?? sourceMs));
          }}
          onDeleteKeystroke={(id) =>
            setHistory((h) => commitProjectEdit(h, (p) => deleteKeystrokeClip(p, id)))
          }
          onUpdateCaptionText={(id, text) =>
            setHistory((h) =>
              commitProjectEdit(h, (p) => ({
                ...p,
                audio: {
                  ...p.audio,
                  captions: p.audio.captions.map((c) => (c.id === id ? { ...c, text } : c)),
                },
              })),
            )
          }
          onDeleteSegment={(id) => {
            setHistory((h) => commitProjectEdit(h, (p) => deleteSegmentById(p, id)));
            setSelectedSegmentId(null);
          }}
          onChangeSegmentSpeed={(id, speed) =>
            setHistory((h) => commitProjectEdit(h, (p) => setSegmentSpeed(p, id, speed)))
          }
        />
      </main>

      <Timeline
        locale={locale}
        project={project}
        playheadMs={playheadMs}
        selectedZoomId={selectedZoomId}
        selectedSegmentId={selectedSegmentId}
        mobileHidden={mobilePane !== "timeline"}
        onSeek={(ms) => {
          setIsPlaying(false);
          setPlayheadMs(clampPlayhead(project, ms));
        }}
        onSelectZoom={(id) => {
          setSelectedZoomId(id);
          if (id) setInspectorTab("zoom");
        }}
        onSelectSegment={(id) => {
          setSelectedSegmentId(id);
          if (id) setInspectorTab("stage");
        }}
        onBeginDragCheckpoint={() => setHistory((h) => pushUndoCheckpoint(h))}
        onMoveResizeZoom={(id, startMs, endMs) =>
          setHistory((h) => replaceProjectLive(h, (p) => updateZoomClip(p, id, { startMs, endMs })))
        }
        onTrimSegment={(id, startDeltaMs, endDeltaMs) =>
          setHistory((h) =>
            commitProjectEdit(h, (p) => trimSegmentById(p, id, startDeltaMs, endDeltaMs)),
          )
        }
        onToggleWebcam={() =>
          setHistory((h) =>
            commitProjectEdit(h, (p) => updateWebcamTrack(p, { enabled: !p.webcam.enabled })),
          )
        }
        onFocusPipTab={() => {
          setInspectorTab("pip");
          setMobilePane("pip");
        }}
        onFocusKeysTab={() => {
          setInspectorTab("keys");
          setMobilePane("pip");
        }}
      />

      {/* Mobile Bottom Tab Bar (< 900px) */}
      <nav className="mobile-bottom-tabs" aria-label="Mobile Studio Views">
        {(
          [
            ["timeline", t.mobileTimeline],
            ["stage", t.mobileStage],
            ["zoom", t.mobileZoom],
            ["pip", t.mobilePip],
          ] as Array<[MobilePane, string]>
        ).map(([paneId, label]) => (
          <button
            key={paneId}
            type="button"
            className={`mobile-tab-btn${mobilePane === paneId ? " active" : ""}`}
            onClick={() => handleMobileTab(paneId)}
          >
            {label}
          </button>
        ))}
      </nav>

      {showCaptureModal && (
        <CaptureModal
          locale={locale}
          onClose={() => setShowCaptureModal(false)}
          onLoaded={handleLoadedCapture}
          onApplyTelemetry={applyTelemetry}
        />
      )}

      {showExportDrawer && (
        <ExportDrawer
          locale={locale}
          project={project}
          evaluator={evaluator}
          health={health}
          audioUrl={audioUrl}
          videoEl={videoEl}
          webcamEl={webcamEl}
          wallpaperImg={wallpaperImg}
          onClose={() => setShowExportDrawer(false)}
        />
      )}
    </div>
  );
}
