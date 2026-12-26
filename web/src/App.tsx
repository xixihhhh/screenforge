import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type AspectRatio,
  type ProjectSummary,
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
  apiGetProject,
  apiListProjects,
  apiSaveProject,
  probeStudioHealth,
} from "./lib/studio-api.js";
import { CaptureModal, type ImportedCapturePayload } from "./components/CaptureModal.js";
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
  const [showCaptureModal, setShowCaptureModal] = useState(false);
  const [showExportDrawer, setShowExportDrawer] = useState(false);

  const [health, setHealth] = useState<StudioHealth>({
    ok: true,
    name: "screenforge",
    version: "0.1.0",
    mode: "browser-offline",
    ffmpegAvailable: false,
  });
  const [projectsList, setProjectsList] = useState<ProjectSummary[]>([]);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  // Local media elements (for recorded/imported screen video, webcam PiP, custom wallpaper)
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [webcamUrl, setWebcamUrl] = useState<string | null>(null);
  const [wallpaperImg, setWallpaperImg] = useState<HTMLImageElement | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const webcamElRef = useRef<HTMLVideoElement | null>(null);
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
            const first = await apiGetProject(list[0]!.id);
            if (!active) return;
            setHistory(createHistoryState(first));
            setSelectedZoomId(first.zoomClips[0]?.id ?? null);
            setSelectedSegmentId(first.videoSegments[0]?.id ?? null);
          }
        } catch {
          // keep local demo project
        }
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Debounced auto-save to SQLite when connected to `screenforge studio`
  useEffect(() => {
    if (health.mode !== "local-studio") return;
    const timer = window.setTimeout(() => {
      void apiSaveProject(project)
        .then(() => {
          setSyncNotice(MESSAGES[locale].savedToSqlite);
          window.setTimeout(() => setSyncNotice(null), 1600);
          return apiListProjects();
        })
        .then((list) => setProjectsList(list))
        .catch(() => {
          // ignore transient sync failure
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [project, health.mode, locale]);

  // PWA File Handling API support (opening `.sforge.json` directly from OS)
  useEffect(() => {
    const win = window as Window & {
      launchQueue?: { setConsumer: (cb: (params: { files?: Array<{ getFile: () => Promise<File> }> }) => void) => void };
    };
    win.launchQueue?.setConsumer((launchParams) => {
      const handle = launchParams.files?.[0];
      if (!handle) return;
      void handle.getFile().then(async (file) => {
        if (file.name.endsWith(".json")) {
          const parsed = normalizeProject(JSON.parse(await file.text()) as Partial<ScreenForgeProject>);
          setHistory(createHistoryState(parsed));
          setPlayheadMs(0);
        } else if (file.type.startsWith("video/")) {
          const url = URL.createObjectURL(file);
          setVideoUrl(url);
        }
      });
    });
  }, []);

  // 60fps Cinema Playback Loop
  useEffect(() => {
    if (!isPlaying) {
      videoElRef.current?.pause();
      webcamElRef.current?.pause();
      return;
    }

    if (videoElRef.current && videoUrl) {
      videoElRef.current.playbackRate = Math.max(0.25, Math.abs(playbackRate));
      void videoElRef.current.play().catch(() => {});
    }
    if (webcamElRef.current && webcamUrl) {
      webcamElRef.current.playbackRate = Math.max(0.25, Math.abs(playbackRate));
      void webcamElRef.current.play().catch(() => {});
    }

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
  }, [isPlaying, playbackRate, durationMs, videoUrl, webcamUrl]);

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
  }, [handleSplit, handleAddZoom, project, selectedZoomId]);

  const handleLoadedCapture = (payload: ImportedCapturePayload) => {
    setIsPlaying(false);
    setVideoUrl(payload.videoUrl ?? null);
    setWebcamUrl(payload.webcamUrl ?? null);
    setHistory(createHistoryState(payload.project));
    setSelectedZoomId(payload.project.zoomClips[0]?.id ?? null);
    setSelectedSegmentId(payload.project.videoSegments[0]?.id ?? null);
    setPlayheadMs(payload.project.source.syntheticDemo ? 2650 : 0);
  };

  const handleUploadWallpaper = (file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setWallpaperImg(img);
      setHistory((h) =>
        commitProjectEdit(h, (p) =>
          updateStageStyle(p, { wallpaperPreset: "custom", customWallpaperUrl: url }),
        ),
      );
    };
    img.src = url;
  };

  const handleSelectProject = async (id: string) => {
    try {
      const loaded = await apiGetProject(id);
      setIsPlaying(false);
      setHistory(createHistoryState(loaded));
      setSelectedZoomId(loaded.zoomClips[0]?.id ?? null);
      setSelectedSegmentId(loaded.videoSegments[0]?.id ?? null);
      setPlayheadMs(loaded.source.syntheticDemo ? 2650 : 0);
    } catch {
      // ignore
    }
  };

  const handleCreateNewProject = async () => {
    try {
      const created = await apiCreateDemoProject(`Demo ${projectsList.length + 1}`);
      const list = await apiListProjects();
      setProjectsList(list);
      setHistory(createHistoryState(created));
      setSelectedZoomId(created.zoomClips[0]?.id ?? null);
      setPlayheadMs(2650);
    } catch {
      // ignore
    }
  };

  const handleMobileTab = (pane: MobilePane) => {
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
          ref={videoElRef}
          src={videoUrl}
          playsInline
          muted={project.audio.muted}
          style={{ display: "none" }}
        />
      )}
      {webcamUrl && (
        <video ref={webcamElRef} src={webcamUrl} playsInline muted style={{ display: "none" }} />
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
        onOpenCapture={() => setShowCaptureModal(true)}
        onOpenExport={() => setShowExportDrawer(true)}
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
          videoEl={videoElRef.current}
          webcamEl={webcamElRef.current}
          wallpaperImg={wallpaperImg}
          selectedZoomId={selectedZoomId}
          onTogglePlay={() => setIsPlaying((v) => !v)}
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
          onChangeTab={setInspectorTab}
          onUpdateStage={(patch) =>
            setHistory((h) => commitProjectEdit(h, (p) => updateStageStyle(p, patch)))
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
          onAddCallout={() =>
            setHistory((h) =>
              commitProjectEdit(h, (p) => addCalloutAtPlayhead(p, playheadRef.current, ["⌘", "K"], "Shortcut")),
            )
          }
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
        />
      )}

      {showExportDrawer && (
        <ExportDrawer
          locale={locale}
          project={project}
          evaluator={evaluator}
          health={health}
          videoEl={videoElRef.current}
          webcamEl={webcamElRef.current}
          wallpaperImg={wallpaperImg}
          onClose={() => setShowExportDrawer(false)}
        />
      )}
    </div>
  );
}
