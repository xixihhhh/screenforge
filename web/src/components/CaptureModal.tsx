import { useEffect, useRef, useState } from "react";
import {
  type CursorEvent,
  type CursorTrack,
  type PageTelemetry,
  parsePageTelemetry,
  importPageTelemetry,
  type ModifierKey,
  type MediaKind,
  defaultWebcamTrack,
  type ScreenForgeProject,
  createDemoProject,
  detectSilenceFromSamples,
  generateAutoZoom,
  isShortcutKey,
  safeCursorEvents,
  normalizeProject,
  parseCursorTrack,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";

export interface ImportedCapturePayload {
  project: ScreenForgeProject;
  files?: Partial<Record<MediaKind, Blob>>;
}

interface CaptureModalProps {
  locale: Locale;
  onClose: () => void;
  onApplyTelemetry: (track: PageTelemetry, offsetMs: number) => void;
  onLoaded: (payload: ImportedCapturePayload) => Promise<void>;
}

async function readVideoInfo(blob: Blob) {
  const media = await import("../lib/browser-media.js");
  return media.readVideoInfo(blob);
}

export async function videoImport(file: File, pendingTrack?: CursorTrack | PageTelemetry | null, offsetMs = 0): Promise<ImportedCapturePayload> {
  const source = await readVideoInfo(file);
  const track = pendingTrack ? { ...pendingTrack, durationMs: source.durationMs, events: safeCursorEvents(pendingTrack.events, source.durationMs) } : {
    version: "1.0" as const,
    sourceWidth: source.width, sourceHeight: source.height, durationMs: source.durationMs, events: [],
  };
  const auto = track.events.length ? generateAutoZoom(track) : { zoomClips: [], keystrokes: [] };
  const project = normalizeProject({
    id: `local-${Date.now().toString(36)}`,
    name: file.name.replace(/\.[^.]+$/, ""),
    source: { ...source, syntheticDemo: false },
    zoomClips: auto.zoomClips,
    keystrokes: auto.keystrokes,
    webcam: { ...defaultWebcamTrack(), enabled: false },
    cursorTrack: track,
  });
  const edited = pendingTrack && "format" in pendingTrack ? importPageTelemetry(project, pendingTrack, offsetMs) : project;
  return { project: edited, files: { video: file } };
}

function collectModifiers(e: KeyboardEvent): ModifierKey[] {
  const mods: ModifierKey[] = [];
  if (e.metaKey) mods.push("Meta");
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  return mods;
}

export function CaptureModal({ locale, onClose, onLoaded, onApplyTelemetry }: CaptureModalProps) {
  const t = MESSAGES[locale];
  const [tab, setTab] = useState<"record" | "import">("record");
  const [includeWebcam, setIncludeWebcam] = useState(true);
  const [includeMic, setIncludeMic] = useState(true);
  const [busy, setBusy] = useState(false);
  const optionalAudio = useRef<File | null>(null);
  const optionalWebcam = useRef<File | null>(null);
  const mixer = useRef<AudioContext | null>(null);
  const [recording, setRecording] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingCursorTrack, setPendingCursorTrack] = useState<CursorTrack | PageTelemetry | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);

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
    void mixer.current?.close();
    mixer.current = null;
  };

  useEffect(() => {
    return () => cleanupStreams();
  }, []);

  // Capture live cursor/click/keystroke telemetry while recording
  useEffect(() => {
    if (!recording) return;
    // Filter before buffering. A stop mousedown precedes the click handler,
    // and a hover over the recorder could otherwise produce a dwell zoom.
    const ignore = (event: Event) =>
      screenRecorderRef.current?.state !== "recording" ||
      document.hidden || event.composedPath().some((element) => element instanceof Element &&
        element.matches("[data-capture-controls], input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]"));
    let lastMove = 0;
    const onMove = (e: MouseEvent) => {
      if (ignore(e)) return;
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
      if (ignore(e)) return;
      eventsRef.current.push({
        tMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
        kind: "click",
        x: Math.min(1, Math.max(0, e.clientX / Math.max(1, window.innerWidth))),
        y: Math.min(1, Math.max(0, e.clientY / Math.max(1, window.innerHeight))),
        button: e.button === 2 ? "right" : "left",
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (ignore(e) || e.repeat || e.isComposing || e.getModifierState("AltGraph")) return;
      const modifiers = collectModifiers(e);
      if (!isShortcutKey(e.key, modifiers)) return;
      eventsRef.current.push({
        tMs: Math.max(0, Math.round(performance.now() - startTimeRef.current)),
        kind: "keydown",
        key: e.key,
        modifiers,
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

  const load = async (read: () => Promise<ImportedCapturePayload>) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await onLoaded(await read());
      onClose();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const finishRecording = async (): Promise<ImportedCapturePayload> => {
    setRecording(false);
    cleanupStreams();

    const screenBlob = new Blob(screenChunksRef.current, { type: "video/webm" });
    const webcamBlob =
      webcamChunksRef.current.length > 0
        ? new Blob(webcamChunksRef.current, { type: "video/webm" })
        : null;

    if (!screenBlob.size) throw new Error("The capture was empty. Try recording again.");
    const info = await readVideoInfo(screenBlob);
    const { durationMs, width, height } = info;

    // Analyze recorded audio track for dead-air silence locally via Web Audio API
    let waveformPeaks: number[] = [];
    let silenceRegions: ScreenForgeProject["audio"]["silenceRegions"] = [];
    if (screenBlob.size <= 64 * 1024 * 1024 && typeof OfflineAudioContext !== "undefined") {
      try {
        const audioCtx = new OfflineAudioContext(1, 1, 48000);
        const decoded = await audioCtx.decodeAudioData(await screenBlob.arrayBuffer());
        const channel = decoded.getChannelData(0);
        const analysis = detectSilenceFromSamples(channel, decoded.sampleRate, {
          thresholdDb: -36,
          minSilenceMs: 450,
          paddingMs: 120,
          waveformBuckets: 120,
        });
        waveformPeaks = analysis.waveformPeaks;
        silenceRegions = analysis.silenceRegions;
      } catch {
        // Screen capture had no audio stream; keep graceful empty waveform
      }
    }

    const cursorTrack: CursorTrack = {
      version: "1.0",
      sourceWidth: width,
      sourceHeight: height,
      durationMs,
      events: safeCursorEvents(eventsRef.current, durationMs),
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
        ...info,
        syntheticDemo: false,
      },
      zoomClips: autoZoom.zoomClips,
      keystrokes: autoZoom.keystrokes,
      webcam: {
        enabled: Boolean(webcamBlob?.size),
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

    return { project, files: { video: screenBlob, ...(webcamBlob?.size ? { webcam: webcamBlob } : {}) } };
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

      const combinedTracks: MediaStreamTrack[] = [...displayStream.getVideoTracks()];
      const audioTracks = [...displayStream.getAudioTracks()];

      if (includeMic) {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          streamsRef.current.push(micStream);
          audioTracks.push(...micStream.getAudioTracks());
        } catch {
          // Proceed cleanly without mic
        }
      }

      // MediaRecorder takes a single audio track. Mix microphone and tab
      // audio explicitly instead of silently dropping the second track.
      if (audioTracks.length > 1) {
        const context = new AudioContext();
        mixer.current = context;
        await context.resume();
        const mix = context.createMediaStreamDestination();
        for (const track of audioTracks) {
          const gain = context.createGain();
          gain.gain.value = 1 / audioTracks.length;
          context.createMediaStreamSource(new MediaStream([track])).connect(gain).connect(mix);
        }
        combinedTracks.push(...mix.stream.getAudioTracks());
      } else {
        combinedTracks.push(...audioTracks);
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
      let webcamDone = Promise.resolve();
      screenRec.onstop = () => {
        if (webcamRecorderRef.current?.state === "recording") webcamRecorderRef.current.stop();
        void load(async () => { await webcamDone; return finishRecording(); });
      };
      screenRecorderRef.current = screenRec;

      if (camStream) {
        const camRec = new MediaRecorder(camStream, { mimeType });
        camRec.ondataavailable = (ev) => {
          if (ev.data.size > 0) webcamChunksRef.current.push(ev.data);
        };
        webcamDone = new Promise<void>((resolve) => { camRec.onstop = () => resolve(); });
        webcamRecorderRef.current = camRec;
        camRec.start(250);
      }

      displayStream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (screenRecorderRef.current?.state === "recording") {
          if (webcamRecorderRef.current?.state === "recording") webcamRecorderRef.current.stop();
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

  const handleImportVideo = (file: File) => load(async () => {
    const payload = await videoImport(file, pendingCursorTrack, offsetMs);
    if (optionalAudio.current) payload.files!.audio = optionalAudio.current;
    if (optionalWebcam.current) {
      payload.files!.webcam = optionalWebcam.current;
      payload.project.webcam.enabled = true;
    }
    return payload;
  });

  const handleImportCursor = async (file: File) => {
    try {
      setBusy(true);
      setPendingCursorTrack(null);
      if (file.size > 16 * 1024 * 1024) throw new Error();
      const raw = JSON.parse(await file.text());
      const parsed = file.name.endsWith(".sforge-telemetry.json") || raw?.format === "sforge-telemetry"
        ? parsePageTelemetry(raw) : parseCursorTrack(raw);
      if (!parsed.events.length) throw new Error();
      setPendingCursorTrack(parsed);
      setErrorMsg(null);
    } catch {
      setErrorMsg(locale === "zh" ? "没有找到可用的操作记录，请检查文件。" : "No usable events found. Check the recording file.");
    } finally {
      setBusy(false);
    }
  };

  const handleImportProject = async (file: File) => {
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      if (raw?.format === "sforge-telemetry" || file.name.endsWith(".sforge-telemetry.json")) {
        await handleImportCursor(file);
        return;
      }
      const parsed = normalizeProject(raw as Partial<ScreenForgeProject>);
      await load(async () => ({ project: parsed }));
    } catch (err) {
      setErrorMsg(`Invalid .sforge.json: ${(err as Error).message}`);
    }
  };

  return (
    <div className="modal-backdrop" data-capture-controls role="dialog" aria-modal="true" aria-label={t.captureModalTitle}>
      <div className="modal-card">
        <div className="modal-header">
          <strong style={{ fontSize: 14 }}>{t.captureModalTitle}</strong>
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={recording || busy}>
            {t.close}
          </button>
        </div>

        <div className="modal-body">
          <div className="seg-group" style={{ width: "100%" }}>
            <button
              type="button"
              style={{ flex: 1 }}
              disabled={recording || busy}
              className={`seg-btn${tab === "record" ? " active" : ""}`}
              onClick={() => setTab("record")}
            >
              ● {t.tabRecord}
            </button>
            <button
              type="button"
              style={{ flex: 1 }}
              disabled={recording || busy}
              className={`seg-btn${tab === "import" ? " active" : ""}`}
              onClick={() => setTab("import")}
            >
              ↑ {t.tabImport}
            </button>
          </div>

          {busy && <div role="status">{locale === "zh" ? "正在读取并保存媒体…" : "Reading and saving media…"}</div>}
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
                  disabled={recording || busy}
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
                  disabled={recording || busy}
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
                      ✓ {pendingCursorTrack.events.length} {locale === "zh" ? "条" : "events"}
                    </span>
                  )}
                </label>
                <input
                  id="sf-cursor-import"
                  type="file"
                  disabled={busy}
                  accept=".json"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleImportCursor(f);
                  }}
                />
                {pendingCursorTrack && "format" in pendingCursorTrack && <>
                  <label className="telemetry-offset">{locale === "zh" ? "时间偏移 ms" : "Time offset in ms"}
                    <input type="number" step="1" defaultValue={0} onChange={e => setOffsetMs(e.currentTarget.valueAsNumber)} />
                  </label>
                  <button type="button" data-testid="apply-telemetry" className="btn btn-cobalt"
                    disabled={busy || !Number.isSafeInteger(offsetMs)}
                    onClick={() => {
                      try {
                        onApplyTelemetry(pendingCursorTrack, offsetMs);
                        onClose();
                      } catch {
                        setErrorMsg(locale === "zh" ? "事件不在原片时间内，请调整偏移。" : "No events overlap the source. Adjust the offset.");
                      }
                    }}>
                    {locale === "zh" ? "替换当前工程的光标、变焦和快捷键" : "Replace pointer, zooms and shortcuts in this project"}
                  </button>
                </>}
              </div>

              <div className="card-block">
                <label className="section-label" htmlFor="sf-webcam-import">{locale === "zh" ? "可选摄像头录像" : "Optional webcam video"}</label>
                <input id="sf-webcam-import" type="file" accept="video/mp4,video/webm" disabled={busy}
                  onChange={(e) => { optionalWebcam.current = e.target.files?.[0] ?? null; }} />
                <label className="section-label" htmlFor="sf-audio-import">{locale === "zh" ? "可选替换音轨" : "Optional replacement audio"}</label>
                <input id="sf-audio-import" type="file" accept="audio/*" disabled={busy}
                  onChange={(e) => { optionalAudio.current = e.target.files?.[0] ?? null; }} />
              </div>
              <div className="card-block">
                <label className="section-label" htmlFor="sf-video-import">
                  {t.importVideoLabel}
                </label>
                <input
                  id="sf-video-import"
                  type="file"
                  disabled={busy}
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
                  disabled={busy}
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
                  void load(async () => ({ project: createDemoProject() }));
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
