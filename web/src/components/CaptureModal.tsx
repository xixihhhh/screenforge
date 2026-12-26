import { useEffect, useRef, useState } from "react";
import {
  type CursorEvent,
  type CursorTrack,
  type ModifierKey,
  type ScreenForgeProject,
  createDemoProject,
  detectSilenceFromSamples,
  generateAutoZoom,
  normalizeProject,
  parseCursorTrack,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";

export interface ImportedCapturePayload {
  project: ScreenForgeProject;
  videoUrl?: string | null;
  webcamUrl?: string | null;
}

interface CaptureModalProps {
  locale: Locale;
  onClose: () => void;
  onLoaded: (payload: ImportedCapturePayload) => void;
}

function collectModifiers(e: KeyboardEvent): ModifierKey[] {
  const mods: ModifierKey[] = [];
  if (e.metaKey) mods.push("Meta");
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  return mods;
}

export function CaptureModal({ locale, onClose, onLoaded }: CaptureModalProps) {
  const t = MESSAGES[locale];
  const [tab, setTab] = useState<"record" | "import">("record");
  const [includeWebcam, setIncludeWebcam] = useState(true);
  const [includeMic, setIncludeMic] = useState(true);
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingCursorTrack, setPendingCursorTrack] = useState<CursorTrack | null>(null);

  const screenRecorderRef = useRef<MediaRecorder | null>(null);
  const webcamRecorderRef = useRef<MediaRecorder | null>(null);
  const screenChunksRef = useRef<Blob[]>([]);
  const webcamChunksRef = useRef<Blob[]>([]);
  const streamsRef = useRef<MediaStream[]>([]);
  const eventsRef = useRef<CursorEvent[]>([]);
  const startTimeRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);

  const cleanupStreams = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    for (const s of streamsRef.current) {
      s.getTracks().forEach((tr) => tr.stop());
    }
    streamsRef.current = [];
  };

  useEffect(() => {
    return () => cleanupStreams();
  }, []);

  // Capture live cursor/click/keystroke telemetry while recording
  useEffect(() => {
    if (!recording) return;
    let lastMove = 0;
    const onMove = (e: MouseEvent) => {
      const now = performance.now();
      if (now - lastMove < 50) return;
      lastMove = now;
      eventsRef.current.push({
        tMs: Math.max(0, Math.round(now - startTimeRef.current)),
        kind: "move",
        x: Math.min(1, Math.max(0, e.clientX / Math.max(1, window.innerWidth))),
        y: Math.min(1, Math.max(0, e.clientY / Math.max(1, window.innerHeight))),
      });
    };
    const onClick = (e: MouseEvent) => {
      eventsRef.current.push({
        tMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
        kind: "click",
        x: Math.min(1, Math.max(0, e.clientX / Math.max(1, window.innerWidth))),
        y: Math.min(1, Math.max(0, e.clientY / Math.max(1, window.innerHeight))),
        button: e.button === 2 ? "right" : "left",
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return;
      eventsRef.current.push({
        tMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
        kind: "keydown",
        key: e.key,
        modifiers: collectModifiers(e),
      });
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    window.addEventListener("mousedown", onClick, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mousedown", onClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [recording]);

  const finishRecording = async () => {
    const durationMs = Math.max(1200, Math.round(performance.now() - startTimeRef.current));
    setRecording(false);
    cleanupStreams();

    const screenBlob = new Blob(screenChunksRef.current, { type: "video/webm" });
    const webcamBlob =
      webcamChunksRef.current.length > 0
        ? new Blob(webcamChunksRef.current, { type: "video/webm" })
        : null;

    const videoUrl = screenBlob.size > 0 ? URL.createObjectURL(screenBlob) : null;
    const webcamUrl = webcamBlob && webcamBlob.size > 0 ? URL.createObjectURL(webcamBlob) : null;

    // Analyze recorded audio track for dead-air silence locally via Web Audio API
    let waveformPeaks: number[] = [];
    let silenceRegions: ScreenForgeProject["audio"]["silenceRegions"] = [];
    if (screenBlob.size > 0 && typeof AudioContext !== "undefined") {
      try {
        const arrayBuf = await screenBlob.arrayBuffer();
        const audioCtx = new AudioContext();
        const decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
        const channel = decoded.getChannelData(0);
        const analysis = detectSilenceFromSamples(channel, decoded.sampleRate, {
          thresholdDb: -36,
          minSilenceMs: 450,
          paddingMs: 120,
          waveformBuckets: 120,
        });
        waveformPeaks = analysis.waveformPeaks;
        silenceRegions = analysis.silenceRegions;
        await audioCtx.close();
      } catch {
        // Screen capture had no audio stream; keep graceful empty waveform
      }
    }

    const cursorTrack: CursorTrack = {
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs,
      events: eventsRef.current,
    };
    const autoZoom = generateAutoZoom(cursorTrack, {
      minScale: 1.65,
      maxScale: 2.25,
      springPreset: "smooth",
    });

    const project = normalizeProject({
      id: `capture-${Date.now().toString(36)}`,
      name: `Screen Recording ${new Date().toLocaleTimeString()}`,
      source: {
        width: 1920,
        height: 1080,
        fps: 60,
        durationMs,
        syntheticDemo: false,
      },
      zoomClips: autoZoom.zoomClips,
      keystrokes: autoZoom.keystrokes,
      webcam: {
        enabled: Boolean(webcamUrl),
        corner: "bottom-right",
        shape: "squircle",
        sizePct: 16,
        shrinkOnZoom: true,
        shrinkScale: 0.68,
        mirror: true,
      },
      audio: {
        sampleRate: 48000,
        waveformPeaks,
        silenceRegions,
        captions: [],
        volume: 1,
        muted: false,
        silenceCutEnabled: false,
      },
      cursorTrack,
    });

    onLoaded({ project, videoUrl, webcamUrl });
    onClose();
  };

  const handleStartCapture = async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      setErrorMsg("Screen capture is unavailable in this browser context. Use Import Local Media or open in Chrome/Edge/Safari.");
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 60 } },
        audio: true,
      });
      streamsRef.current.push(displayStream);

      const combinedTracks = [...displayStream.getVideoTracks()];
      const displayAudio = displayStream.getAudioTracks();
      if (displayAudio.length > 0) combinedTracks.push(...displayAudio);

      if (includeMic) {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          streamsRef.current.push(micStream);
          combinedTracks.push(...micStream.getAudioTracks());
        } catch {
          // Proceed cleanly without mic
        }
      }

      let camStream: MediaStream | null = null;
      if (includeWebcam) {
        try {
          camStream = await navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 640 } },
          });
          streamsRef.current.push(camStream);
        } catch {
          camStream = null;
        }
      }

      screenChunksRef.current = [];
      webcamChunksRef.current = [];
      eventsRef.current = [];
      startTimeRef.current = performance.now();

      const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";

      const screenRec = new MediaRecorder(new MediaStream(combinedTracks), { mimeType });
      screenRec.ondataavailable = (ev) => {
        if (ev.data.size > 0) screenChunksRef.current.push(ev.data);
      };
      screenRec.onstop = () => {
        void finishRecording();
      };
      screenRecorderRef.current = screenRec;

      if (camStream) {
        const camRec = new MediaRecorder(camStream, { mimeType });
        camRec.ondataavailable = (ev) => {
          if (ev.data.size > 0) webcamChunksRef.current.push(ev.data);
        };
        webcamRecorderRef.current = camRec;
        camRec.start(250);
      }

      displayStream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (screenRecorderRef.current?.state === "recording") {
          webcamRecorderRef.current?.stop();
          screenRecorderRef.current.stop();
        }
      });

      screenRec.start(250);
      setRecording(true);
      setElapsedMs(0);
      timerRef.current = window.setInterval(() => {
        setElapsedMs(Math.round(performance.now() - startTimeRef.current));
      }, 100);
    } catch (err) {
      cleanupStreams();
      setErrorMsg((err as Error).message || "Capture cancelled.");
    }
  };

  const handleStopCapture = () => {
    if (webcamRecorderRef.current?.state === "recording") {
      webcamRecorderRef.current.stop();
    }
    if (screenRecorderRef.current?.state === "recording") {
      screenRecorderRef.current.stop();
    }
  };

  const handleImportVideo = async (file: File) => {
    setErrorMsg(null);
    const url = URL.createObjectURL(file);
    const probe = document.createElement("video");
    probe.preload = "metadata";
    probe.src = url;
    await new Promise<void>((resolve) => {
      probe.onloadedmetadata = () => resolve();
      probe.onerror = () => resolve();
      window.setTimeout(resolve, 2500);
    });

    const durationMs =
      Number.isFinite(probe.duration) && probe.duration > 0.2
        ? Math.round(probe.duration * 1000)
        : 12000;
    const width = probe.videoWidth || 1920;
    const height = probe.videoHeight || 1080;

    const track = pendingCursorTrack ?? {
      version: "1.0" as const,
      sourceWidth: width,
      sourceHeight: height,
      durationMs,
      events: [],
    };
    const autoZoom = track.events.length > 0 ? generateAutoZoom(track) : { zoomClips: [], keystrokes: [] };

    const project = normalizeProject({
      id: `local-${Date.now().toString(36)}`,
      name: file.name.replace(/\.[^.]+$/, ""),
      source: {
        videoPath: file.name,
        width,
        height,
        fps: 60,
        durationMs,
        syntheticDemo: false,
      },
      zoomClips: autoZoom.zoomClips,
      keystrokes: autoZoom.keystrokes,
      cursorTrack: track,
    });

    onLoaded({ project, videoUrl: url, webcamUrl: null });
    onClose();
  };

  const handleImportCursor = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseCursorTrack(text);
      setPendingCursorTrack(parsed);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(`Invalid .cursor-track.json: ${(err as Error).message}`);
    }
  };

  const handleImportProject = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = normalizeProject(JSON.parse(text) as Partial<ScreenForgeProject>);
      onLoaded({ project: parsed, videoUrl: null, webcamUrl: null });
      onClose();
    } catch (err) {
      setErrorMsg(`Invalid .sforge.json: ${(err as Error).message}`);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={t.captureModalTitle}>
      <div className="modal-card">
        <div className="modal-header">
          <strong style={{ fontSize: 14 }}>{t.captureModalTitle}</strong>
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={recording}>
            {t.close}
          </button>
        </div>

        <div className="modal-body">
          <div className="seg-group" style={{ width: "100%" }}>
            <button
              type="button"
              style={{ flex: 1 }}
              className={`seg-btn${tab === "record" ? " active" : ""}`}
              onClick={() => setTab("record")}
            >
              ● {t.tabRecord}
            </button>
            <button
              type="button"
              style={{ flex: 1 }}
              className={`seg-btn${tab === "import" ? " active" : ""}`}
              onClick={() => setTab("import")}
            >
              ↑ {t.tabImport}
            </button>
          </div>

          {errorMsg && (
            <div
              className="card-block"
              style={{ borderColor: "rgba(255, 77, 46, 0.55)", color: "#FFA694", fontSize: 12 }}
            >
              {errorMsg}
            </div>
          )}

          {tab === "record" ? (
            <>
              <div className="toggle-row">
                <span>{t.includeWebcam}</span>
                <button
                  type="button"
                  className={`switch-btn${includeWebcam ? " on" : ""}`}
                  onClick={() => setIncludeWebcam((v) => !v)}
                  disabled={recording}
                >
                  <span className="switch-knob" />
                </button>
              </div>
              <div className="toggle-row">
                <span>{t.includeMic}</span>
                <button
                  type="button"
                  className={`switch-btn${includeMic ? " on" : ""}`}
                  onClick={() => setIncludeMic((v) => !v)}
                  disabled={recording}
                >
                  <span className="switch-knob" />
                </button>
              </div>
              <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>{t.captureHint}</p>

              {recording ? (
                <div className="card-block" style={{ borderColor: "var(--vermilion)" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 8, color: "#FF9B89", fontWeight: 600 }}>
                      <span className="status-dot vermilion" />
                      {t.recordingActive}
                    </span>
                    <span className="tabular" style={{ fontWeight: 700 }}>
                      {(elapsedMs / 1000).toFixed(1)}s
                    </span>
                  </div>
                  <button type="button" className="btn btn-primary" onClick={handleStopCapture}>
                    ■ {t.stopRecording}
                  </button>
                </div>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => void handleStartCapture()}>
                  ● {t.startRecording}
                </button>
              )}
            </>
          ) : (
            <>
              <div className="card-block">
                <label className="section-label" htmlFor="sf-cursor-import">
                  {t.importCursorLabel}
                  {pendingCursorTrack && (
                    <span style={{ color: "var(--emerald)" }}>
                      ✓ {pendingCursorTrack.events.length} events
                    </span>
                  )}
                </label>
                <input
                  id="sf-cursor-import"
                  type="file"
                  accept=".json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportCursor(f);
                  }}
                />
              </div>

              <div className="card-block">
                <label className="section-label" htmlFor="sf-video-import">
                  {t.importVideoLabel}
                </label>
                <input
                  id="sf-video-import"
                  type="file"
                  accept="video/mp4,video/webm,.mp4,.webm"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportVideo(f);
                  }}
                />
              </div>

              <div className="card-block">
                <label className="section-label" htmlFor="sf-proj-import">
                  {t.importProjectLabel}
                </label>
                <input
                  id="sf-proj-import"
                  type="file"
                  accept=".json,.sforge.json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportProject(f);
                  }}
                />
              </div>

              <button
                type="button"
                className="btn"
                onClick={() => {
                  onLoaded({ project: createDemoProject(), videoUrl: null, webcamUrl: null });
                  onClose();
                }}
              >
                ↺ {t.reloadDemo}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
