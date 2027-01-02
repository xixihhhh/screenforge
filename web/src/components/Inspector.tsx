import { SourceMasks, type MaskPreviewProps } from "./SourceMasks.js";
import { useMemo, useRef } from "react";
import {
  MAX_SPOTLIGHT_RADIUS,
  MIN_SPOTLIGHT_RADIUS,
  SPRING_PRESETS,
  type DeviceBezelStyle,
  type KeystrokePosition,
  type ScreenForgeProject,
  type RedactionMask,
  type SpringPreset,
  type StageStyle,
  type StudioPresentationPatch,
  WALLPAPER_PRESETS,
  type WallpaperPresetId,
  type WebcamCorner,
  type WebcamPipTrack,
  type WebcamShape,
  type ZoomClip,
  clamp,
  defaultKeystrokeHudConfig,
  resolveDeviceBezel,
  resolveSpotlightConfig,
  stepSpring1D,
} from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";

export type InspectorTabId = "stage" | "zoom" | "pip" | "keys";

interface InspectorProps extends MaskPreviewProps {
  locale: Locale;
  project: ScreenForgeProject;
  activeTab: InspectorTabId;
  selectedZoomId: string | null;
  selectedSegmentId: string | null;
  mobileHidden?: boolean;
  onChangeTab: (tab: InspectorTabId) => void;
  selectingMask: boolean;
  onToggleMask: () => void;
  onMasksChange: (masks: RedactionMask[]) => void;
  onUpdateStage: (patch: Partial<StageStyle>) => void;
  onApplyPresentation: (patch: StudioPresentationPatch) => void;
  onUploadWallpaper: (file: File) => void;
  onSelectZoom: (id: string) => void;
  onUpdateZoom: (id: string, patch: Partial<ZoomClip>) => void;
  onDeleteZoom: (id: string) => void;
  onAddZoom: () => void;
  onUpdateWebcam: (patch: Partial<WebcamPipTrack>) => void;
  onAddCallout: (keys?: string[], label?: string) => void;
  onPreviewKeystroke: (sourceMs: number) => void;
  onDeleteKeystroke: (id: string) => void;
  onUpdateCaptionText: (id: string, text: string) => void;
  onDeleteSegment: (id: string) => void;
  onChangeSegmentSpeed: (id: string, speed: number) => void;
}

const WALLPAPER_ORDER: WallpaperPresetId[] = [
  "alpine-slate",
  "warm-paper",
  "copper-studio",
  "matte-obsidian",
  "bauhaus-grid",
  "mesh-sand",
  "nordic-mist",
  "emerald-dusk",
  "sunset-clay",
  "solid-graphite",
  "pure-white",
  "custom",
];

function SpringCurvePreview({ preset }: { preset: SpringPreset }) {
  const pathD = useMemo(() => {
    const spec = SPRING_PRESETS[preset] ?? SPRING_PRESETS.smooth;
    let state = { value: 0, velocity: 0 };
    const pts: string[] = [];
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const x = (i / steps) * 260;
      const y = 62 - clamp(state.value, -0.1, 1.3) * 44;
      pts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
      state = stepSpring1D(state, 1, spec, 1 / 96);
    }
    return pts.join(" ");
  }, [preset]);

  const spec = SPRING_PRESETS[preset];

  return (
    <div className="card-block" style={{ padding: 10, gap: 6 }}>
      <div className="section-label">
        <span>{spec.label}</span>
        <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
          k={spec.stiffness} c={spec.damping} m={spec.mass}
        </span>
      </div>
      <svg viewBox="0 0 260 72" style={{ width: "100%", height: 64, display: "block" }}>
        <line x1="0" y1="18" x2="260" y2="18" stroke="#252A36" strokeDasharray="3 3" />
        <line x1="0" y1="62" x2="260" y2="62" stroke="#252A36" />
        <path d={pathD} fill="none" stroke="#3B82F6" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    </div>
  );
}

export function Inspector({
  locale,
  project,
  activeTab,
  selectedZoomId,
  selectedSegmentId,
  mobileHidden,
  onChangeTab,
  selectingMask,
  onToggleMask,
  onMasksChange,
  playheadMs, movingMaskId, onMaskPreview,
  onUpdateStage,
  onApplyPresentation,
  onUploadWallpaper,
  onSelectZoom,
  onUpdateZoom,
  onDeleteZoom,
  onAddZoom,
  onUpdateWebcam,
  onAddCallout,
  onPreviewKeystroke,
  onDeleteKeystroke,
  onUpdateCaptionText,
  onDeleteSegment,
  onChangeSegmentSpeed,
}: InspectorProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const t = MESSAGES[locale];

  const selectedZoom = project.zoomClips.find((z) => z.id === selectedZoomId) ?? null;
  const selectedSegment = project.videoSegments.find((s) => s.id === selectedSegmentId) ?? null;
  const activeBezel = resolveDeviceBezel(project.stage.windowFrame);
  const tiltEnabled = project.stage.tilt3dEnabled !== false;
  const tiltStrength = clamp(project.stage.tilt3dStrength ?? 0.45, 0, 1);
  const spotlightCfg = resolveSpotlightConfig(project.stage);
  const keystrokeHud = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();

  const handleXYPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!selectedZoom) return;
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    if (e.buttons === 0 && e.type === "pointermove") return;
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0.04, 0.96);
    const fy = clamp((e.clientY - rect.top) / Math.max(1, rect.height), 0.04, 0.96);
    onUpdateZoom(selectedZoom.id, {
      focusX: Math.round(fx * 1000) / 1000,
      focusY: Math.round(fy * 1000) / 1000,
    });
  };

  return (
    <aside className={`inspector-pane${mobileHidden ? " mobile-hidden" : ""}`} aria-label="Studio Inspector">
      <div className="inspector-tabs" role="tablist">
        {(
          [
            ["stage", t.tabStage],
            ["zoom", t.tabZoom],
            ["pip", t.tabPip],
            ["keys", t.tabCaptions],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`inspector-tab${activeTab === id ? " active" : ""}`}
            onClick={() => onChangeTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="inspector-body">
        {activeTab === "stage" && (
          <>
            <SourceMasks project={project} locale={locale} selecting={selectingMask && !movingMaskId}
              playheadMs={playheadMs} movingMaskId={movingMaskId} onMaskPreview={onMaskPreview}
              onToggle={onToggleMask} onChange={onMasksChange} />
            <div className="field-section">
              <div className="section-label">
                <span>{t.wallpaperHeading}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t.customUpload}
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUploadWallpaper(file);
                }}
              />
              <div className="wallpaper-grid">
                {WALLPAPER_ORDER.map((wpId) => {
                  const spec = WALLPAPER_PRESETS[wpId];
                  return (
                    <button
                      key={wpId}
                      type="button"
                      className={`wallpaper-swatch${project.stage.wallpaperPreset === wpId ? " active" : ""}`}
                      style={{
                        background: `linear-gradient(${spec.angleDeg}deg, ${spec.backgroundHex}, ${spec.secondaryHex})`,
                      }}
                      onClick={() =>
                        onUpdateStage({
                          wallpaperPreset: wpId,
                          backgroundHex: spec.backgroundHex,
                        })
                      }
                      title={spec.name}
                    >
                      <span className="wallpaper-swatch-name">{spec.name.split(" ")[0]}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field-section">
              <div className="section-label">{t.windowBezel}</div>
              <div className="seg-group device-frames">
                {(
                  [
                    ["macos-window", "macos", t.bezelMacos],
                    ["browser-chrome", "browser", t.bezelBrowser],
                    ["phone-frame", "phone", t.bezelPhone],
                    ["none", "none", t.bezelNone],
                  ] as Array<[DeviceBezelStyle, string, string]>
                ).map(([frame, testSuffix, label]) => (
                  <button
                    key={frame}
                    type="button"
                    style={{ flex: 1 }}
                    className={`seg-btn${activeBezel === frame ? " active" : ""}`}
                    data-testid={`frame-${testSuffix}`}
                    data-bezel={frame}
                    aria-pressed={activeBezel === frame}
                    onClick={() => onApplyPresentation({ bezel: frame })}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {activeBezel === "browser-chrome" && (
                <label className="slider-row">
                  <div className="slider-header">
                    <span>{t.browserUrlLabel}</span>
                  </div>
                  <input
                    type="text"
                    className="input-text"
                    data-testid="browser-url-input"
                    value={project.stage.windowUrl ?? ""}
                    placeholder="https://app.screenforge.dev"
                    onChange={(e) => onUpdateStage({ windowUrl: e.target.value })}
                  />
                </label>
              )}
              {activeBezel === "macos-window" && (
                <label className="slider-row">
                  <div className="slider-header">
                    <span>{t.windowTitleLabel}</span>
                  </div>
                  <input
                    type="text"
                    className="input-text"
                    data-testid="window-title-input"
                    value={project.stage.windowTitle ?? ""}
                    placeholder={project.name}
                    onChange={(e) => onUpdateStage({ windowTitle: e.target.value })}
                  />
                </label>
              )}
            </div>

            <div className="field-section">
              <div className="toggle-row">
                <span>{t.tilt3dHeading}</span>
                <button
                  type="button"
                  className={`switch-btn${tiltEnabled ? " on" : ""}`}
                  data-testid="tilt-3d-toggle"
                  onClick={() => onApplyPresentation({ tilt3dEnabled: !tiltEnabled })}
                  aria-pressed={tiltEnabled}
                >
                  <span className="switch-knob" />
                </button>
              </div>
              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.tilt3dStrength}</span>
                  <span className="slider-val">{Math.round(tiltStrength * 100)}%</span>
                </div>
                <input
                  type="range"
                  data-testid="tilt-3d-strength"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={!tiltEnabled}
                  value={tiltStrength}
                  onChange={(e) => onApplyPresentation({ tilt3dStrength: Number(e.target.value) })}
                />
              </label>
            </div>

            <div className="field-section">
              <div className="toggle-row">
                <span>{t.spotlightHeading}</span>
                <button
                  type="button"
                  className={`switch-btn${spotlightCfg.enabled ? " on" : ""}`}
                  data-testid="spotlight-toggle"
                  onClick={() => onApplyPresentation({ spotlightEnabled: !spotlightCfg.enabled })}
                  aria-pressed={spotlightCfg.enabled}
                >
                  <span className="switch-knob" />
                </button>
              </div>
              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.spotlightStrength}</span>
                  <span className="slider-val">{Math.round(spotlightCfg.strength * 100)}%</span>
                </div>
                <input
                  type="range"
                  data-testid="spotlight-strength"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={!spotlightCfg.enabled}
                  value={spotlightCfg.strength}
                  onChange={(e) => onApplyPresentation({ spotlightStrength: Number(e.target.value) })}
                />
              </label>
              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.spotlightRadius}</span>
                  <span className="slider-val">{Math.round(spotlightCfg.radius * 100)}%</span>
                </div>
                <input
                  type="range"
                  data-testid="spotlight-radius"
                  min={MIN_SPOTLIGHT_RADIUS}
                  max={MAX_SPOTLIGHT_RADIUS}
                  step={0.02}
                  disabled={!spotlightCfg.enabled}
                  value={spotlightCfg.radius}
                  onChange={(e) => onApplyPresentation({ spotlightRadius: Number(e.target.value) })}
                />
              </label>
            </div>

            <div className="field-section">
              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.paddingLabel}</span>
                  <span className="slider-val">{project.stage.paddingPct}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={22}
                  step={1}
                  value={project.stage.paddingPct}
                  onChange={(e) => onUpdateStage({ paddingPct: Number(e.target.value) })}
                />
              </label>

              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.radiusLabel}</span>
                  <span className="slider-val">{project.stage.cornerRadius}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={36}
                  step={1}
                  value={project.stage.cornerRadius}
                  onChange={(e) => onUpdateStage({ cornerRadius: Number(e.target.value) })}
                />
              </label>

              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.shadowLabel}</span>
                  <span className="slider-val">{Math.round(project.stage.shadowStrength * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={project.stage.shadowStrength}
                  onChange={(e) => onUpdateStage({ shadowStrength: Number(e.target.value) })}
                />
              </label>

              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.blurStrength}</span>
                  <span className="slider-val">{Math.round(project.stage.motionBlurStrength * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={project.stage.motionBlurStrength}
                  onChange={(e) => onUpdateStage({ motionBlurStrength: Number(e.target.value) })}
                />
              </label>

              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.cursorScale}</span>
                  <span className="slider-val">{project.stage.cursorScale.toFixed(2)}×</span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={2.4}
                  step={0.05}
                  value={project.stage.cursorScale}
                  onChange={(e) => onUpdateStage({ cursorScale: Number(e.target.value) })}
                />
              </label>

              <div className="toggle-row">
                <span>{t.showCursor}</span>
                <button
                  type="button"
                  className={`switch-btn${project.stage.cursorVisible ? " on" : ""}`}
                  onClick={() => onUpdateStage({ cursorVisible: !project.stage.cursorVisible })}
                  aria-pressed={project.stage.cursorVisible}
                >
                  <span className="switch-knob" />
                </button>
              </div>
            </div>

            {selectedSegment && (
              <div className="card-block">
                <div className="section-label">
                  <span>{t.segmentControls}: {selectedSegment.label || selectedSegment.id}</span>
                  {project.videoSegments.length > 1 && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => onDeleteSegment(selectedSegment.id)}
                    >
                      {t.deleteSegment}
                    </button>
                  )}
                </div>
                <div className="seg-group">
                  {[0.75, 1, 1.25, 1.5, 2].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      style={{ flex: 1 }}
                      className={`seg-btn tabular${selectedSegment.speed === spd ? " active" : ""}`}
                      onClick={() => onChangeSegmentSpeed(selectedSegment.id, spd)}
                    >
                      {spd}×
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === "zoom" && (
          <>
            {selectedZoom ? (
              <>
                <div className="section-label">
                  <span>{selectedZoom.label || selectedZoom.id}</span>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => onDeleteZoom(selectedZoom.id)}
                  >
                    {t.deleteClip}
                  </button>
                </div>

                <label className="slider-row">
                  <div className="slider-header">
                    <span>{t.zoomScale}</span>
                    <span className="slider-val">{selectedZoom.scale.toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min={1.2}
                    max={3.5}
                    step={0.05}
                    value={selectedZoom.scale}
                    onChange={(e) => onUpdateZoom(selectedZoom.id, { scale: Number(e.target.value) })}
                  />
                </label>

                <div className="field-section">
                  <div className="section-label">{t.zoomPreset}</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                    {(
                      [
                        ["snappy", t.presetSnappy],
                        ["smooth", t.presetSmooth],
                        ["cinematic", t.presetCinematic],
                        ["mechanical", t.presetMechanical],
                      ] as Array<[SpringPreset, string]>
                    ).map(([presetId, label]) => (
                      <button
                        key={presetId}
                        type="button"
                        className={`btn btn-sm${selectedZoom.springPreset === presetId ? " btn-cobalt" : ""}`}
                        onClick={() => onUpdateZoom(selectedZoom.id, { springPreset: presetId })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <SpringCurvePreview preset={selectedZoom.springPreset} />

                <div className="toggle-row">
                  <span>{t.followCursor}</span>
                  <button
                    type="button"
                    className={`switch-btn${selectedZoom.followCursor ? " on" : ""}`}
                    onClick={() => onUpdateZoom(selectedZoom.id, { followCursor: !selectedZoom.followCursor })}
                    aria-pressed={selectedZoom.followCursor}
                  >
                    <span className="switch-knob" />
                  </button>
                </div>

                <div className="field-section">
                  <div className="section-label">
                    <span>{t.focusPoint}</span>
                    <span className="tabular">
                      {Math.round(selectedZoom.focusX * 100)}%, {Math.round(selectedZoom.focusY * 100)}%
                    </span>
                  </div>
                  <div
                    className="xy-pad"
                    onPointerDown={handleXYPointer}
                    onPointerMove={handleXYPointer}
                  >
                    <div
                      className="xy-crosshair"
                      style={{
                        left: `${selectedZoom.focusX * 100}%`,
                        top: `${selectedZoom.focusY * 100}%`,
                      }}
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="card-block">
                <p style={{ margin: 0, color: "var(--ink-secondary)", fontSize: 12 }}>
                  {t.noZoomSelected}
                </p>
                <button type="button" className="btn btn-cobalt" onClick={onAddZoom}>
                  + {t.addZoom}
                </button>
              </div>
            )}

            <div className="field-section">
              <div className="section-label">
                <span>{t.zoomClipHeading} ({project.zoomClips.length})</span>
              </div>
              {project.zoomClips.map((z) => (
                <button
                  key={z.id}
                  type="button"
                  className={`btn${z.id === selectedZoomId ? " btn-cobalt" : ""}`}
                  style={{ justifyContent: "space-between", width: "100%" }}
                  onClick={() => onSelectZoom(z.id)}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                    {z.label || z.id}
                  </span>
                  <span className="tabular">
                    {z.scale.toFixed(1)}× · {(z.startMs / 1000).toFixed(1)}s
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {activeTab === "pip" && (
          <>
            <div className="toggle-row">
              <span>{t.pipEnable}</span>
              <button
                type="button"
                className={`switch-btn${project.webcam.enabled ? " on" : ""}`}
                onClick={() => onUpdateWebcam({ enabled: !project.webcam.enabled })}
                aria-pressed={project.webcam.enabled}
              >
                <span className="switch-knob" />
              </button>
            </div>

            <div className="field-section">
              <div className="section-label">{t.pipShape}</div>
              <div className="seg-group" style={{ width: "100%" }}>
                {(
                  [
                    ["circle", t.shapeCircle],
                    ["squircle", t.shapeSquircle],
                    ["rounded", t.shapeRounded],
                  ] as Array<[WebcamShape, string]>
                ).map(([shape, label]) => (
                  <button
                    key={shape}
                    type="button"
                    style={{ flex: 1 }}
                    className={`seg-btn${project.webcam.shape === shape ? " active" : ""}`}
                    onClick={() => onUpdateWebcam({ shape })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-section">
              <div className="section-label">{t.pipCorner}</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                {(
                  [
                    ["top-left", t.cornerTL],
                    ["top-right", t.cornerTR],
                    ["bottom-left", t.cornerBL],
                    ["bottom-right", t.cornerBR],
                  ] as Array<[WebcamCorner, string]>
                ).map(([corner, label]) => (
                  <button
                    key={corner}
                    type="button"
                    className={`btn btn-sm${project.webcam.corner === corner ? " btn-cobalt" : ""}`}
                    onClick={() => onUpdateWebcam({ corner })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="slider-row">
              <div className="slider-header">
                <span>{t.pipSize}</span>
                <span className="slider-val">{project.webcam.sizePct}%</span>
              </div>
              <input
                type="range"
                min={10}
                max={30}
                step={1}
                value={project.webcam.sizePct}
                onChange={(e) => onUpdateWebcam({ sizePct: Number(e.target.value) })}
              />
            </label>

            <div className="toggle-row">
              <span>{t.pipShrink}</span>
              <button
                type="button"
                className={`switch-btn${project.webcam.shrinkOnZoom ? " on" : ""}`}
                onClick={() => onUpdateWebcam({ shrinkOnZoom: !project.webcam.shrinkOnZoom })}
                aria-pressed={project.webcam.shrinkOnZoom}
              >
                <span className="switch-knob" />
              </button>
            </div>
          </>
        )}

        {activeTab === "keys" && (
          <>
            <div className="field-section">
              <div className="toggle-row">
                <span>{t.keystrokeHudToggle}</span>
                <button
                  type="button"
                  className={`switch-btn${keystrokeHud.enabled ? " on" : ""}`}
                  data-testid="keystroke-hud-toggle"
                  onClick={() => onApplyPresentation({ keystrokeEnabled: !keystrokeHud.enabled })}
                  aria-pressed={keystrokeHud.enabled}
                >
                  <span className="switch-knob" />
                </button>
              </div>

              <div className="section-label">{t.keystrokePosition}</div>
              <div className="seg-group" style={{ width: "100%" }}>
                {(
                  [
                    ["bottom-left", t.posBottomLeft],
                    ["bottom-center", t.posBottomCenter],
                    ["bottom-right", t.posBottomRight],
                  ] as Array<[KeystrokePosition, string]>
                ).map(([pos, label]) => (
                  <button
                    key={pos}
                    type="button"
                    style={{ flex: 1 }}
                    className={`seg-btn${keystrokeHud.position === pos ? " active" : ""}`}
                    data-testid={`keystroke-pos-${pos}`}
                    aria-pressed={keystrokeHud.position === pos}
                    onClick={() => onApplyPresentation({ keystrokePosition: pos })}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="slider-row">
                <div className="slider-header">
                  <span>{t.keystrokeDuration}</span>
                  <span className="slider-val">{(keystrokeHud.displayMs / 1000).toFixed(2)}s</span>
                </div>
                <input
                  type="range"
                  data-testid="keystroke-duration-slider"
                  min={500}
                  max={3500}
                  step={50}
                  value={keystrokeHud.displayMs}
                  onChange={(e) => onApplyPresentation({ keystrokeDisplayMs: Number(e.target.value) })}
                />
              </label>

              <div className="section-label">{t.quickShortcuts}</div>
              <div className="quick-keys-row">
                <button
                  type="button"
                  className="btn btn-sm tabular"
                  data-testid="insert-key-cmdk"
                  onClick={() => onAddCallout(["⌘", "K"], "⌘ K")}
                >
                  + ⌘ K
                </button>
                <button
                  type="button"
                  className="btn btn-sm tabular"
                  data-testid="insert-key-shiftcmdp"
                  onClick={() => onAddCallout(["⇧", "⌘", "P"], "⇧ ⌘ P")}
                >
                  + ⇧⌘P
                </button>
                <button
                  type="button"
                  className="btn btn-sm tabular"
                  data-testid="insert-key-enter"
                  onClick={() => onAddCallout(["↵"], "Enter")}
                >
                  + Enter
                </button>
              </div>
            </div>

            <div className="field-section">
              <div className="section-label">
                <span>{t.keystrokeTrack} ({project.keystrokes.length})</span>
                <button type="button" className="btn btn-sm" onClick={() => onAddCallout()}>
                  {t.addCallout}
                </button>
              </div>
              {project.keystrokes.map((k) => (
                <div
                  key={k.id}
                  className="toggle-row"
                  style={{ padding: "7px 9px" }}
                >
                  <button
                    type="button"
                    className="keystroke-item-btn"
                    data-testid={`preview-keystroke-${k.id}`}
                    onClick={() => onPreviewKeystroke(Math.round((k.startMs + k.endMs) / 2))}
                  >
                    <span
                      className="tabular"
                      style={{
                        padding: "2px 6px",
                        borderRadius: 4,
                        background: "var(--amber-soft)",
                        color: "#FDE68A",
                        border: "1px solid rgba(245, 158, 11, 0.55)",
                        fontSize: 11,
                        fontWeight: 700,
                      }}
                    >
                      {k.keys.join(" ")}
                    </span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12 }}>
                      {k.label}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => onDeleteKeystroke(k.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="field-section">
              <div className="section-label">{t.captionsTrack} ({project.audio.captions.length})</div>
              {project.audio.captions.map((cap) => (
                <div key={cap.id} className="card-block" style={{ padding: 9, gap: 6 }}>
                  <span className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                    {(cap.startMs / 1000).toFixed(1)}s – {(cap.endMs / 1000).toFixed(1)}s
                  </span>
                  <input
                    type="text"
                    className="input-text"
                    value={cap.text}
                    onChange={(e) => onUpdateCaptionText(cap.id, e.target.value)}
                  />
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}
