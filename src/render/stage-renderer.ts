/**
 * 60fps Cinema Mastering Stage Canvas2D Compositor.
 *
 * Shared by Studio preview, browser WebM and local FFmpeg export.
 * 1. Curated editorial studio wallpapers (11 built-in gradient/solid + custom uploaded image)
 * 2. Device Bezels (`none` / `macos-window` / `browser-chrome` / `phone-frame` + legacy aliases)
 * 3. Velocity-driven 3D perspective tilt + directional specular edge highlight
 * 4. Real 2nd-order spring camera viewport crop (`frame.viewport`, zero black-edge leaks)
 * 5. Subtle velocity-coupled directional motion blur trails
 * 6. Smooth cursor + animated vermilion click ripple rings
 * 7. Configurable Webcam PiP (circle / squircle / rounded + auto-shrink on zoom)
 * 8. Smooth fade-in/out tactile Keystroke HUD capsules (`⌘K`, `⇧⌘P`, `↵`)
 * 9. Synchronized subtitle captions
 */
import {
  type CameraFrameState,
  evaluateKeystrokeEnvelope,
  projectTilt3DPoint,
} from "../engine/spring-camera.js";
import {
  type ScreenForgeProject,
  type RedactionMask,
  defaultKeystrokeHudConfig,
  resolveDeviceBezel,
  validateRedactionMasks,
  WALLPAPER_PRESETS,
  clamp,
} from "../types/project.js";
import { drawSyntheticSaasScreen } from "./synthetic-saas.js";

type VideoSource = HTMLVideoElement | HTMLCanvasElement | ImageBitmap;

function sourceSize(source?: VideoSource | null) {
  if (!source) return null;
  if ("videoWidth" in source) {
    if (source.readyState < 2 || !source.videoWidth || !source.videoHeight) return null;
    return { width: source.videoWidth, height: source.videoHeight };
  }
  return { width: source.width, height: source.height };
}

// One native-size source surface per output canvas. The original media is
// never modified. Every sample (main and both trails) reads the same opaque
// result, avoiding edge leaks from filtering or a trail's shifted viewport.
const sourceSurfaces = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>();
const cardSurfaces = new WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>();

function getReusableSurface(
  cache: WeakMap<CanvasRenderingContext2D, CanvasRenderingContext2D>,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  errorMsg: string,
) {
  const existing = cache.get(ctx);
  if (existing && existing.canvas.width === width && existing.canvas.height === height) return existing;
  // Browser canvas, or the caller's compatible native Canvas2D implementation.
  const canvas = ctx.canvas.ownerDocument
    ? ctx.canvas.ownerDocument.createElement("canvas")
    : new (ctx.canvas.constructor as new (w: number, h: number) => HTMLCanvasElement)(width, height);
  canvas.width = width;
  canvas.height = height;
  const surface = canvas.getContext("2d");
  if (!surface) throw new Error(errorMsg);
  cache.set(ctx, surface);
  return surface;
}

function sourceSurface(ctx: CanvasRenderingContext2D, width: number, height: number) {
  return getReusableSurface(sourceSurfaces, ctx, width, height, "Cannot prepare the masked frame. Rendering stopped.");
}

function cardSurface(ctx: CanvasRenderingContext2D, width: number, height: number) {
  return getReusableSurface(cardSurfaces, ctx, width, height, "Cannot prepare the 3D perspective stage surface.");
}

/** Outward rounding covers every pixel touched by a fractional selection. */
export function sourceMaskBounds(mask: RedactionMask, width: number, height: number) {
  const margin = mask.paddingPx ?? 0;
  const left = Math.max(0, Math.floor(mask.x * width) - margin);
  const top = Math.max(0, Math.floor(mask.y * height) - margin);
  const right = Math.min(width, Math.ceil((mask.x + mask.width) * width) + margin);
  const bottom = Math.min(height, Math.ceil((mask.y + mask.height) * height) + margin);
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function maskedSource(
  ctx: CanvasRenderingContext2D, project: ScreenForgeProject, sourceMs: number,
  video: VideoSource | null | undefined, sample?: { startMs: number; endMs: number },
): VideoSource | null | undefined {
  const masks = project.redactionMasks;
  validateRedactionMasks(masks);
  if (!masks?.length) return video;
  if (!Number.isFinite(sourceMs)) throw new Error("Cannot determine source time for masking.");
  // Treat uncertain samples as an interval, not a rounded point. Preview
  // elements can lag the playhead during scrubs. Cover all masks while seeking.
  const element = video && "videoWidth" in video ? video : null;
  const current = element ? element.currentTime * 1000 : sourceMs;
  const guard = video ? 1000 / Math.max(1, project.source.fps || 1) : 0;
  const from = Math.min(sourceMs, current, sample?.startMs ?? sourceMs) - guard;
  const to = Math.max(sourceMs, current, sample?.endMs ?? sourceMs) + guard;
  const uncertain = element?.seeking || !Number.isFinite(from) || !Number.isFinite(to);
  const active = masks.filter((mask) => uncertain ||
    (to >= (mask.startMs ?? 0) && from < (mask.endMs ?? Infinity)));
  if (!active.length) return video;

  const size = sourceSize(video);
  const synthetic = project.source.syntheticDemo && !project.source.videoPath;
  if (!size && !synthetic) return null;
  const width = size?.width ?? 1920;
  const height = size?.height ?? 1080;
  const surface = sourceSurface(ctx, width, height);
  surface.save();
  try {
    surface.resetTransform();
    surface.globalAlpha = 1;
    surface.globalCompositeOperation = "source-over";
    surface.clearRect(0, 0, width, height);
    if (video && size) surface.drawImage(video, 0, 0);
    else drawSyntheticSaasScreen(surface, width, height, sourceMs);
    for (const mask of active) {
      const rect = sourceMaskBounds(mask, width, height);
      surface.fillStyle = mask.color ?? "#000000";
      surface.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
  } finally {
    surface.restore();
  }
  return surface.canvas;
}

export interface StageMediaSources {
  /** Decoded source-frame interval when known (before speed changes). */
  sourceSample?: { startMs: number; endMs: number };
  videoEl?: VideoSource | null;
  webcamEl?: VideoSource | null;
  wallpaperImg?: HTMLImageElement | null;
}

export interface StageFrameLayout {
  frameX: number;
  frameY: number;
  frameW: number;
  frameH: number;
  contentX: number;
  contentY: number;
  contentW: number;
  contentH: number;
  titleBarH: number;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function squirclePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
): void {
  const r = size * 0.34;
  roundRectPath(ctx, x, y, size, size, r);
}

/**
 * Computes exact layout rectangle for the framed capture window inside a stage canvas.
 */
export function computeStageLayout(
  project: ScreenForgeProject,
  canvasWidth: number,
  canvasHeight: number,
): StageFrameLayout {
  const padFrac = clamp(project.stage.paddingPct, 0, 24) / 100;
  const availW = canvasWidth * (1 - padFrac * 2);
  const availH = canvasHeight * (1 - padFrac * 2);

  const srcAspect = Math.max(0.25, project.source.width / Math.max(1, project.source.height));
  const bezel = resolveDeviceBezel(project.stage.windowFrame);
  if (bezel === "phone-frame") {
    // Fit the entire source between the camera and home bar. In particular,
    // a landscape recording is never stretched or silently cropped to portrait.
    const frameW = Math.min(availW, availH * 9 / 16);
    const frameH = frameW * 16 / 9;
    const contentW = Math.min(frameW * 0.944, (frameH - frameW * 0.17) * srcAspect);
    const contentH = contentW / srcAspect;
    return {
      frameX: (canvasWidth - frameW) / 2, frameY: (canvasHeight - frameH) / 2,
      frameW, frameH, contentW, contentH, titleBarH: 0,
      contentX: (canvasWidth - contentW) / 2, contentY: (canvasHeight - contentH) / 2,
    };
  }
  // Keep layout in floating-point stage coordinates. Rounding here would
  // move the mask and pointer relative to the title bar at 4K.
  const unit = Math.min(canvasWidth, canvasHeight);
  const titleBarH = Math.min(
    availW / 6,
    availH * srcAspect / (6 + srcAspect),
    unit * (bezel === "macos-window" ? 0.036 : bezel === "browser-chrome" ? 0.052 : bezel === "minimal" ? 0.012 : 0),
  );

  // Fit source content inside available padded region keeping natural aspect ratio
  let contentW = availW;
  let contentH = contentW / srcAspect;
  if (contentH + titleBarH > availH) {
    contentH = availH - titleBarH;
    contentW = contentH * srcAspect;
  }

  const frameW = contentW;
  const frameH = contentH + titleBarH;
  const frameX = (canvasWidth - frameW) / 2;
  const frameY = (canvasHeight - frameH) / 2;

  return {
    frameX,
    frameY,
    frameW,
    frameH,
    contentX: frameX,
    contentY: frameY + titleBarH,
    contentW,
    contentH,
    titleBarH,
  };
}

function drawWallpaper(
  ctx: CanvasRenderingContext2D,
  project: ScreenForgeProject,
  width: number,
  height: number,
  wallpaperImg?: HTMLImageElement | null,
): void {
  const preset = WALLPAPER_PRESETS[project.stage.wallpaperPreset] ?? WALLPAPER_PRESETS["alpine-slate"];

  if (project.stage.wallpaperPreset === "custom" && wallpaperImg && wallpaperImg.complete && wallpaperImg.naturalWidth > 0) {
    const imgRatio = wallpaperImg.naturalWidth / wallpaperImg.naturalHeight;
    const canvasRatio = width / height;
    let drawW = width;
    let drawH = height;
    let offsetX = 0;
    let offsetY = 0;
    if (imgRatio > canvasRatio) {
      drawW = height * imgRatio;
      offsetX = -(drawW - width) / 2;
    } else {
      drawH = width / imgRatio;
      offsetY = -(drawH - height) / 2;
    }
    ctx.drawImage(wallpaperImg, offsetX, offsetY, drawW, drawH);
    return;
  }

  const rad = ((preset.angleDeg - 90) * Math.PI) / 180;
  const cx = width / 2;
  const cy = height / 2;
  const halfDiag = Math.hypot(width, height) * 0.5;
  const grad = ctx.createLinearGradient(
    cx - Math.cos(rad) * halfDiag,
    cy - Math.sin(rad) * halfDiag,
    cx + Math.cos(rad) * halfDiag,
    cy + Math.sin(rad) * halfDiag,
  );
  const bg =
    project.stage.wallpaperPreset === "custom" && project.stage.backgroundHex
      ? project.stage.backgroundHex
      : preset.backgroundHex;
  grad.addColorStop(0, bg);
  grad.addColorStop(1, preset.secondaryHex);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  if (preset.pattern === "mesh") {
    const r1 = ctx.createRadialGradient(
      width * 0.18,
      height * 0.2,
      10,
      width * 0.18,
      height * 0.2,
      width * 0.55,
    );
    r1.addColorStop(0, `${preset.accentHex}88`);
    r1.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = r1;
    ctx.fillRect(0, 0, width, height);

    const r2 = ctx.createRadialGradient(
      width * 0.84,
      height * 0.8,
      10,
      width * 0.84,
      height * 0.8,
      width * 0.48,
    );
    r2.addColorStop(0, `${preset.accentHex}66`);
    r2.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = r2;
    ctx.fillRect(0, 0, width, height);
  } else if (preset.pattern === "grid") {
    const step = Math.max(24, Math.round(width / 26));
    ctx.strokeStyle = `${preset.accentHex}75`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();
  } else if (preset.pattern === "grain") {
    // Soft directional studio vignette glow (non-neon, architectural lighting)
    const sheen = ctx.createRadialGradient(
      width * 0.5,
      height * 0.08,
      20,
      width * 0.5,
      height * 0.45,
      width * 0.72,
    );
    sheen.addColorStop(0, `${preset.accentHex}44`);
    sheen.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, width, height);
  }
}

function drawCursorVector(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  pressed: boolean,
): void {
  ctx.save();
  ctx.translate(x, y);
  const s = scale * (pressed ? 0.88 : 1.0);
  ctx.scale(s, s);
  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;

  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(5.6, 16.8);
  ctx.lineTo(9.8, 25.4);
  ctx.lineTo(13.2, 23.7);
  ctx.lineTo(9.1, 15.2);
  ctx.lineTo(16.2, 15.2);
  ctx.closePath();

  ctx.fillStyle = "#111318";
  ctx.fill();
  ctx.lineWidth = 1.9;
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function drawWebcamPip(
  ctx: CanvasRenderingContext2D,
  project: ScreenForgeProject,
  frame: CameraFrameState,
  width: number,
  height: number,
  webcamEl?: VideoSource | null,
): void {
  if (!project.webcam.enabled || frame.webcamScaleFactor <= 0.02) return;
  const source = sourceSize(webcamEl);
  if (!source && (!project.source.syntheticDemo || project.source.webcamPath)) return;

  const baseSize = width * (clamp(project.webcam.sizePct, 8, 35) / 100);
  const size = Math.max(44, baseSize * frame.webcamScaleFactor);
  const margin = Math.max(16, Math.min(width, height) * 0.036);

  let px = width - size - margin;
  let py = height - size - margin;
  if (project.webcam.corner === "top-left") {
    px = margin;
    py = margin;
  } else if (project.webcam.corner === "top-right") {
    px = width - size - margin;
    py = margin;
  } else if (project.webcam.corner === "bottom-left") {
    px = margin;
    py = height - size - margin;
  }

  ctx.save();
  if (project.webcam.shadow !== false) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
  }

  const clipShape = () => {
    if (project.webcam.shape === "circle") {
      ctx.beginPath();
      ctx.arc(px + size / 2, py + size / 2, size / 2, 0, Math.PI * 2);
      ctx.closePath();
    } else if (project.webcam.shape === "squircle") {
      squirclePath(ctx, px, py, size);
    } else {
      roundRectPath(ctx, px, py, size, size, size * 0.16);
    }
  };

  // Fill backing for drop shadow
  clipShape();
  ctx.fillStyle = "#151922";
  ctx.fill();

  ctx.shadowColor = "transparent";
  ctx.save();
  clipShape();
  ctx.clip();

  if (webcamEl && source) {
    const { width: vw, height: vh } = source;
    const minDim = Math.min(vw, vh);
    const sx = (vw - minDim) / 2;
    const sy = (vh - minDim) / 2;
    if (project.webcam.mirror) {
      ctx.translate(px + size, py);
      ctx.scale(-1, 1);
      ctx.drawImage(webcamEl, sx, sy, minDim, minDim, 0, 0, size, size);
    } else {
      ctx.drawImage(webcamEl, sx, sy, minDim, minDim, px, py, size, size);
    }
  } else {
    // Crisp editorial studio presenter camera preview (zero generic emojis)
    const bgGrad = ctx.createLinearGradient(px, py, px + size, py + size);
    bgGrad.addColorStop(0, "#1E2634");
    bgGrad.addColorStop(1, "#0E121A");
    ctx.fillStyle = bgGrad;
    ctx.fillRect(px, py, size, size);

    // Subtle studio key light backdrop
    const light = ctx.createRadialGradient(
      px + size * 0.35,
      py + size * 0.25,
      size * 0.05,
      px + size * 0.5,
      py + size * 0.45,
      size * 0.65,
    );
    light.addColorStop(0, "rgba(59, 130, 246, 0.24)");
    light.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = light;
    ctx.fillRect(px, py, size, size);

    // Minimal geometric presenter silhouette
    const bob = Math.sin(frame.sourceMs * 0.004) * (size * 0.012);
    ctx.fillStyle = "#2E394D";
    ctx.beginPath();
    ctx.ellipse(px + size * 0.5, py + size * 0.92 + bob * 0.4, size * 0.36, size * 0.27, 0, Math.PI, 0, false);
    ctx.fill();

    ctx.fillStyle = "#E5BFA4";
    ctx.beginPath();
    ctx.arc(px + size * 0.5, py + size * 0.43 + bob, size * 0.175, 0, Math.PI * 2);
    ctx.fill();

    // Hair contour
    ctx.fillStyle = "#191E28";
    ctx.beginPath();
    ctx.arc(px + size * 0.5, py + size * 0.38 + bob, size * 0.18, Math.PI * 1.05, Math.PI * 1.98);
    ctx.fill();

    // Small live presenter audio indicator dot at bottom
    const speaking = !frame.muted && Math.abs(Math.sin(frame.sourceMs * 0.016)) > 0.28;
    roundRectPath(ctx, px + size * 0.22, py + size * 0.81, size * 0.56, Math.max(14, size * 0.13), 7);
    ctx.fillStyle = "rgba(12, 14, 18, 0.78)";
    ctx.fill();
    ctx.fillStyle = speaking ? "#10B981" : "#646D80";
    ctx.beginPath();
    ctx.arc(px + size * 0.33, py + size * 0.875, Math.max(2.5, size * 0.025), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#E5E7EB";
    ctx.font = `600 ${Math.max(8, Math.round(size * 0.075))}px 'JetBrains Mono', monospace`;
    ctx.fillText("CAM", px + size * 0.41, py + size * 0.9);
  }
  ctx.restore();

  // Crisp precision rim
  clipShape();
  ctx.lineWidth = Math.max(1.5, size * 0.018);
  ctx.strokeStyle = project.webcam.borderColor ?? "rgba(255, 255, 255, 0.24)";
  ctx.stroke();
  ctx.restore();
}

function drawKeystrokeHud(
  ctx: CanvasRenderingContext2D,
  project: ScreenForgeProject,
  frame: CameraFrameState,
  width: number,
  height: number,
): void {
  const hud = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();
  if (!hud.enabled || frame.activeKeystrokes.length === 0) return;
  const clip = frame.activeKeystrokes[frame.activeKeystrokes.length - 1]!;
  const envelope = evaluateKeystrokeEnvelope(clip, frame.sourceMs, hud.fadeMs);
  if (!envelope.visible || envelope.opacity <= 0.005) return;

  const keys = clip.keys.length > 0 ? clip.keys : [clip.label];

  const fontSize = Math.max(13, Math.round(height * 0.028));
  const keyH = Math.round(fontSize * 1.68);
  const padX = Math.round(fontSize * 0.68);
  const gap = Math.round(fontSize * 0.42);

  ctx.save();
  ctx.font = `700 ${fontSize}px 'JetBrains Mono', 'SF Mono', monospace`;
  const keyWidths = keys.map((k) => Math.max(keyH, Math.ceil(ctx.measureText(k).width + padX * 1.4)));
  const keysTotalW = keyWidths.reduce((a, b) => a + b, 0) + gap * Math.max(0, keys.length - 1);

  const hasSubLabel = Boolean(clip.label && clip.label !== keys.join(" ") && clip.label !== keys.join(""));
  const subFontSize = Math.max(11, Math.round(fontSize * 0.72));
  ctx.font = `500 ${subFontSize}px Inter, -apple-system, sans-serif`;
  const subW = hasSubLabel ? Math.ceil(ctx.measureText(clip.label).width + padX * 1.4) : 0;

  const pillW = keysTotalW + subW + padX * 2;
  const pillH = keyH + Math.round(fontSize * 0.74);
  const margin = Math.max(16, Math.round(height * 0.04));
  const position = clip.position ?? hud.position;

  let x = (width - pillW) / 2;
  let y = height - pillH - margin - (frame.activeCaption ? Math.round(height * 0.072) : 0);
  if (position === "bottom-left") {
    x = margin;
  } else if (position === "bottom-right") {
    x = width - pillW - margin;
  } else if (position === "top-center") {
    y = margin;
  }

  // Smooth fade-in/out opacity, gentle vertical float, and subtle micro-scale around pill center
  const liftPx = envelope.offsetYNorm * Math.max(4, Math.round(height * 0.015));
  const centerX = x + pillW / 2;
  const centerY = y + pillH / 2 + liftPx;
  ctx.globalAlpha *= envelope.opacity;
  ctx.translate(centerX, centerY);
  ctx.scale(envelope.scale, envelope.scale);
  ctx.translate(-pillW / 2, -pillH / 2);

  ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
  ctx.shadowBlur = 22;
  ctx.shadowOffsetY = 8;
  roundRectPath(ctx, 0, 0, pillW, pillH, 13);
  const pillBg = ctx.createLinearGradient(0, 0, 0, pillH);
  pillBg.addColorStop(0, "rgba(20, 24, 34, 0.94)");
  pillBg.addColorStop(1, "rgba(11, 14, 21, 0.95)");
  ctx.fillStyle = pillBg;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(245, 158, 11, 0.72)";
  ctx.stroke();

  let cursorX = padX;
  const keyY = (pillH - keyH) / 2;
  keys.forEach((keyText, idx) => {
    const kw = keyWidths[idx]!;
    // Sculpted tactile keycap bottom bevel
    roundRectPath(ctx, cursorX, keyY + 2, kw, keyH, 7);
    ctx.fillStyle = "rgba(6, 8, 12, 0.88)";
    ctx.fill();

    // Keycap top surface
    roundRectPath(ctx, cursorX, keyY, kw, keyH, 7);
    const capBg = ctx.createLinearGradient(0, keyY, 0, keyY + keyH);
    capBg.addColorStop(0, "#2A3245");
    capBg.addColorStop(1, "#1C2230");
    ctx.fillStyle = capBg;
    ctx.fill();
    ctx.strokeStyle = "#F59E0B";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Crisp top specular keycap hairline
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cursorX + 6, keyY + 1.5);
    ctx.lineTo(cursorX + kw - 6, keyY + 1.5);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#FEF3C7";
    ctx.font = `700 ${fontSize}px 'JetBrains Mono', 'SF Mono', monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(keyText, cursorX + kw / 2, keyY + keyH / 2 + 0.5);
    cursorX += kw + gap;
  });

  if (hasSubLabel) {
    ctx.fillStyle = "#CBD5E1";
    ctx.font = `500 ${subFontSize}px Inter, -apple-system, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(clip.label, cursorX + padX * 0.4, pillH / 2 + 0.5);
  }
  ctx.restore();
}

function drawCaptionPill(
  ctx: CanvasRenderingContext2D,
  frame: CameraFrameState,
  width: number,
  height: number,
): void {
  if (!frame.activeCaption || !frame.activeCaption.text.trim()) return;
  const text = frame.activeCaption.text.trim();
  const fontSize = Math.max(12, Math.round(height * 0.024));
  ctx.save();
  ctx.font = `500 ${fontSize}px Inter, -apple-system, 'PingFang SC', sans-serif`;
  const maxTextW = width * 0.78;
  let measured = ctx.measureText(text).width;
  let display = text;
  if (measured > maxTextW) {
    while (display.length > 10 && ctx.measureText(`${display}…`).width > maxTextW) {
      display = display.slice(0, -1);
    }
    display = `${display}…`;
    measured = ctx.measureText(display).width;
  }

  const padX = Math.round(fontSize * 0.95);
  const padY = Math.round(fontSize * 0.46);
  const pillW = measured + padX * 2;
  const pillH = fontSize + padY * 2;
  const x = (width - pillW) / 2;
  const y = height - pillH - Math.max(12, Math.round(height * 0.025));

  roundRectPath(ctx, x, y, pillW, pillH, 9);
  ctx.fillStyle = "rgba(12, 14, 18, 0.84)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = "#F3F5F8";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(display, width / 2, y + pillH / 2 + 0.5);
  ctx.restore();
}

/**
 * Draws the framed device bezel, clipped video content, motion blur trails,
 * click ripples, and smooth cinema cursor into `targetCtx` using `layout`.
 */
function drawFramedWindowContents(
  targetCtx: CanvasRenderingContext2D,
  project: ScreenForgeProject,
  frame: CameraFrameState,
  layout: StageFrameLayout,
  scaledRadius: number,
  videoEl: VideoSource | null | undefined,
): void {
  const bezel = resolveDeviceBezel(project.stage.windowFrame);
  const phone = bezel === "phone-frame";

  targetCtx.save();
  roundRectPath(targetCtx, layout.frameX, layout.frameY, layout.frameW, layout.frameH, scaledRadius);
  targetCtx.clip();

  // 3. Optional Device Bezel Chrome
  if (phone) {
    const { frameX: x, frameY: y, frameW: w, frameH: h } = layout;
    const rim = targetCtx.createLinearGradient(x, y, x + w, y + h);
    ["#c4cad4", "#4a515e", "#dce0e6", "#535865", "#949eae"].forEach((color, i) => rim.addColorStop(i / 4, color));
    targetCtx.fillStyle = rim;
    targetCtx.fillRect(x, y, w, h);
    roundRectPath(targetCtx, x + w * 0.009, y + w * 0.009, w * 0.982, h - w * 0.018, w * 0.106);
    targetCtx.fillStyle = "#090b10";
    targetCtx.fill();

    // Top Dynamic Island / Earpiece capsule
    const islandX = x + w * 0.36;
    const islandY = y + w * 0.026;
    const islandW = w * 0.28;
    const islandH = w * 0.04;
    roundRectPath(targetCtx, islandX, islandY, islandW, islandH, islandH / 2);
    targetCtx.fillStyle = "#141923";
    targetCtx.fill();
    targetCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    targetCtx.lineWidth = Math.max(0.75, w * 0.0025);
    targetCtx.stroke();

    // Earpiece speaker slot inside top island
    roundRectPath(targetCtx, islandX + islandW * 0.16, islandY + islandH * 0.38, islandW * 0.42, islandH * 0.24, islandH * 0.12);
    targetCtx.fillStyle = "#2b3342";
    targetCtx.fill();

    // Front sapphire camera lens dot + specular glint
    const lensX = islandX + islandW * 0.78;
    const lensY = islandY + islandH * 0.5;
    targetCtx.fillStyle = "#1f2b44";
    targetCtx.beginPath();
    targetCtx.arc(lensX, lensY, islandH * 0.28, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.fillStyle = "#4d6fa8";
    targetCtx.beginPath();
    targetCtx.arc(lensX, lensY, islandH * 0.14, 0, Math.PI * 2);
    targetCtx.fill();

    // Bottom home indicator bar
    roundRectPath(targetCtx, x + w * 0.34, y + h - w * 0.047, w * 0.32, w * 0.01, w * 0.005);
    targetCtx.fillStyle = "#c4c8d1";
    targetCtx.fill();
  } else if (bezel === "browser-chrome" && layout.titleBarH > 0) {
    const { frameX: x, frameY: y, frameW: w, titleBarH: h } = layout;
    const barGrad = targetCtx.createLinearGradient(x, y, x, y + h);
    barGrad.addColorStop(0, "#262C37");
    barGrad.addColorStop(1, "#1D222C");
    targetCtx.fillStyle = barGrad;
    targetCtx.fillRect(x, y, w, h);
    targetCtx.fillStyle = "#2F3747";
    targetCtx.fillRect(x, y + h - 1, w, 1);

    // Back / forward navigation chevrons
    targetCtx.lineWidth = Math.max(1, h * 0.038);
    targetCtx.lineJoin = targetCtx.lineCap = "round";
    targetCtx.strokeStyle = "#bdc4cf";
    for (const [i, dir] of [-1, 1].entries()) {
      const cx = x + h * (0.52 + i * 0.58);
      targetCtx.beginPath();
      targetCtx.moveTo(cx - dir * h * 0.12, y + h * 0.38);
      targetCtx.lineTo(cx + dir * h * 0.01, y + h * 0.5);
      targetCtx.lineTo(cx - dir * h * 0.12, y + h * 0.62);
      targetCtx.stroke();
    }

    // Rounded address bar pill
    const pillX = x + h * 1.55;
    const pillY = y + h * 0.17;
    const pillW = Math.max(h * 1.8, w - h * 2.45);
    const pillH = h * 0.66;
    roundRectPath(targetCtx, pillX, pillY, pillW, pillH, pillH / 2);
    targetCtx.fillStyle = "#111620";
    targetCtx.fill();
    targetCtx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    targetCtx.lineWidth = Math.max(0.75, h * 0.02);
    targetCtx.stroke();

    // Vector HTTPS security lock icon inside address bar
    const lockH = pillH * 0.48;
    const lockW = lockH * 0.78;
    const lockX = pillX + pillH * 0.42;
    const lockY = pillY + (pillH - lockH) / 2;
    targetCtx.save();
    targetCtx.strokeStyle = "#34D399";
    targetCtx.fillStyle = "#34D399";
    targetCtx.lineWidth = Math.max(1, lockH * 0.14);
    targetCtx.beginPath();
    targetCtx.arc(lockX + lockW / 2, lockY + lockH * 0.34, lockW * 0.3, Math.PI, 0, false);
    targetCtx.stroke();
    roundRectPath(targetCtx, lockX, lockY + lockH * 0.38, lockW, lockH * 0.58, lockW * 0.18);
    targetCtx.fill();
    targetCtx.restore();

    // URL / Title inside address bar
    const addressText = project.stage.windowUrl || project.stage.windowTitle || project.name;
    targetCtx.fillStyle = "#CBD3DF";
    targetCtx.font = `500 ${h * 0.29}px Inter, -apple-system, sans-serif`;
    targetCtx.textAlign = "left";
    targetCtx.textBaseline = "middle";
    const textX = lockX + lockW + pillH * 0.3;
    targetCtx.fillText(addressText, textX, y + h / 2 + 0.5, Math.max(20, pillX + pillW - textX - pillH * 0.35));

    // Browser overflow menu dots
    targetCtx.fillStyle = "#9BA5B8";
    for (let i = -1; i <= 1; i++) {
      targetCtx.beginPath();
      targetCtx.arc(x + w - h * 0.44, y + h * (0.5 + 0.11 * i), h * 0.03, 0, Math.PI * 2);
      targetCtx.fill();
    }
  } else if (bezel === "macos-window" && layout.titleBarH > 0) {
    const barGrad = targetCtx.createLinearGradient(layout.frameX, layout.frameY, layout.frameX, layout.frameY + layout.titleBarH);
    barGrad.addColorStop(0, "#202634");
    barGrad.addColorStop(1, "#171C26");
    targetCtx.fillStyle = barGrad;
    targetCtx.fillRect(layout.frameX, layout.frameY, layout.frameW, layout.titleBarH);
    targetCtx.fillStyle = "#293244";
    targetCtx.fillRect(layout.frameX, layout.frameY + layout.titleBarH - 1, layout.frameW, 1);

    const dotR = layout.titleBarH * 0.165;
    const dotY = layout.frameY + layout.titleBarH / 2;
    const dotStart = layout.frameX + layout.titleBarH * 0.65;
    const dotStep = dotR * 3.1;
    const lights: Array<[string, string]> = [
      ["#FF5F56", "#E0443E"],
      ["#FFBD2E", "#DEA123"],
      ["#27C93F", "#1AAB29"],
    ];
    lights.forEach(([fill, stroke], i) => {
      targetCtx.fillStyle = fill;
      targetCtx.strokeStyle = stroke;
      targetCtx.lineWidth = Math.max(0.6, dotR * 0.16);
      targetCtx.beginPath();
      targetCtx.arc(dotStart + i * dotStep, dotY, dotR, 0, Math.PI * 2);
      targetCtx.fill();
      targetCtx.stroke();
    });

    const title = project.stage.windowTitle || project.name;
    targetCtx.fillStyle = "#A3AEBF";
    targetCtx.font = `500 ${layout.titleBarH * 0.36}px Inter, -apple-system, sans-serif`;
    targetCtx.textAlign = "center";
    targetCtx.textBaseline = "middle";
    targetCtx.fillText(title, layout.frameX + layout.frameW / 2, dotY, layout.frameW - layout.titleBarH * 4);
  } else if (bezel === "minimal" && layout.titleBarH > 0) {
    targetCtx.fillStyle = "#1D222E";
    targetCtx.fillRect(layout.frameX, layout.frameY, layout.frameW, layout.titleBarH);
  }

  // 4. Clipped Content Viewport with 2nd-Order Spring Camera Transform
  targetCtx.save();
  targetCtx.beginPath();
  if (phone) {
    roundRectPath(targetCtx, layout.contentX, layout.contentY, layout.contentW, layout.contentH, layout.frameW * 0.037);
  } else {
    targetCtx.rect(layout.contentX, layout.contentY, layout.contentW, layout.contentH);
  }
  targetCtx.clip();

  const { viewport } = frame;
  const source = sourceSize(videoEl);
  const drawSourcePass = (offsetXNorm: number, offsetYNorm: number, alpha: number) => {
    targetCtx.save();
    targetCtx.globalAlpha = alpha;
    if (videoEl && source) {
      const { width: vw, height: vh } = source;
      const sx = clamp(viewport.x + offsetXNorm, 0, 1 - viewport.width) * vw;
      const sy = clamp(viewport.y + offsetYNorm, 0, 1 - viewport.height) * vh;
      const sw = viewport.width * vw;
      const sh = viewport.height * vh;
      targetCtx.drawImage(
        videoEl,
        sx,
        sy,
        sw,
        sh,
        layout.contentX,
        layout.contentY,
        layout.contentW,
        layout.contentH,
      );
    } else if (project.source.syntheticDemo && !project.source.videoPath) {
      const scaleX = layout.contentW / (viewport.width * 1920);
      const scaleY = layout.contentH / (viewport.height * 1080);
      const vx = clamp(viewport.x + offsetXNorm, 0, 1 - viewport.width);
      const vy = clamp(viewport.y + offsetYNorm, 0, 1 - viewport.height);
      targetCtx.translate(layout.contentX - vx * 1920 * scaleX, layout.contentY - vy * 1080 * scaleY);
      targetCtx.scale(scaleX, scaleY);
      drawSyntheticSaasScreen(targetCtx, 1920, 1080, frame.sourceMs);
    }
    targetCtx.restore();
  };

  drawSourcePass(0, 0, 1);

  // Subtle velocity-coupled directional motion blur echoes when camera whips smoothly
  if (frame.motionBlurMagnitude > 0.05) {
    const spread = frame.motionBlurMagnitude * 0.014;
    const dx = Math.cos(frame.motionBlurAngleRad) * spread;
    const dy = Math.sin(frame.motionBlurAngleRad) * spread;
    drawSourcePass(-dx, -dy, 0.22 * frame.motionBlurMagnitude);
    drawSourcePass(dx * 0.6, dy * 0.6, 0.14 * frame.motionBlurMagnitude);
  }

  // Helper mapping normalized source [0..1] into screen content pixels inside active viewport
  const mapSourceToStage = (nx: number, ny: number) => ({
    x: layout.contentX + ((nx - viewport.x) / viewport.width) * layout.contentW,
    y: layout.contentY + ((ny - viewport.y) / viewport.height) * layout.contentH,
  });

  // 4.5 Smart Click Spotlight Vignette (smooth highlight circle + soft-edge vignette synced across Canvas & FFmpeg)
  const spotlight = frame.spotlight;
  if (spotlight?.enabled && spotlight.intensity > 0.004) {
    const spotPos = mapSourceToStage(spotlight.focusX, spotlight.focusY);
    const minDim = Math.min(layout.contentW, layout.contentH);
    const innerR = Math.max(12, minDim * spotlight.radius * (0.86 + 0.14 * spotlight.progress));
    const maxCornerDist = Math.max(
      Math.hypot(spotPos.x - layout.contentX, spotPos.y - layout.contentY),
      Math.hypot(layout.contentX + layout.contentW - spotPos.x, spotPos.y - layout.contentY),
      Math.hypot(spotPos.x - layout.contentX, layout.contentY + layout.contentH - spotPos.y),
      Math.hypot(layout.contentX + layout.contentW - spotPos.x, layout.contentY + layout.contentH - spotPos.y),
    );
    const outerR = Math.max(innerR * 2.1, maxCornerDist);
    const dimAlpha = clamp(spotlight.intensity * 0.74, 0, 0.78);

    targetCtx.save();
    const vig = targetCtx.createRadialGradient(
      spotPos.x,
      spotPos.y,
      innerR * 0.62,
      spotPos.x,
      spotPos.y,
      outerR,
    );
    vig.addColorStop(0, "rgba(5, 8, 15, 0)");
    vig.addColorStop(0.28, `rgba(5, 8, 15, ${(dimAlpha * 0.12).toFixed(4)})`);
    vig.addColorStop(0.62, `rgba(5, 8, 15, ${(dimAlpha * 0.72).toFixed(4)})`);
    vig.addColorStop(1, `rgba(5, 8, 15, ${dimAlpha.toFixed(4)})`);
    targetCtx.fillStyle = vig;
    targetCtx.fillRect(layout.contentX, layout.contentY, layout.contentW, layout.contentH);

    // Subtle luminous highlight ring framing the click focus area
    const ringAlpha = clamp(spotlight.intensity * 0.42, 0, 0.45);
    targetCtx.strokeStyle = `rgba(96, 165, 250, ${(ringAlpha * 0.52).toFixed(4)})`;
    targetCtx.lineWidth = Math.max(3, minDim * 0.0085);
    targetCtx.beginPath();
    targetCtx.arc(spotPos.x, spotPos.y, innerR, 0, Math.PI * 2);
    targetCtx.stroke();

    targetCtx.strokeStyle = `rgba(255, 255, 255, ${ringAlpha.toFixed(4)})`;
    targetCtx.lineWidth = Math.max(1.2, minDim * 0.0028);
    targetCtx.beginPath();
    targetCtx.arc(spotPos.x, spotPos.y, innerR, 0, Math.PI * 2);
    targetCtx.stroke();
    targetCtx.restore();
  }

  // 5. Click Ripple Rings (Vermilion `#FF4D2E`)
  for (const ripple of frame.activeRipples) {
    const pos = mapSourceToStage(ripple.x, ripple.y);
    const radiusPx = ripple.radiusNorm * layout.contentW * Math.sqrt(frame.scale);
    targetCtx.save();
    targetCtx.strokeStyle = project.stage.clickRippleColor || "#FF4D2E";
    targetCtx.globalAlpha = ripple.opacity * 0.9;
    targetCtx.lineWidth = Math.max(2, layout.contentW * 0.003);
    targetCtx.beginPath();
    targetCtx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
    targetCtx.stroke();

    targetCtx.globalAlpha = ripple.opacity * 0.24;
    targetCtx.fillStyle = project.stage.clickRippleColor || "#FF4D2E";
    targetCtx.beginPath();
    targetCtx.arc(pos.x, pos.y, radiusPx * 0.55, 0, Math.PI * 2);
    targetCtx.fill();
    targetCtx.restore();
  }

  // 6. Smoothed Cinema Cursor
  if (frame.cursor.visible) {
    const curPos = mapSourceToStage(frame.cursor.x, frame.cursor.y);
    const responsiveCursorScale =
      project.stage.cursorScale * Math.max(0.65, layout.contentW / 1080) * Math.min(1.25, Math.sqrt(frame.scale));
    drawCursorVector(targetCtx, curPos.x, curPos.y, responsiveCursorScale, frame.cursor.pressed);
  }

  targetCtx.restore(); // end content clip
  targetCtx.restore(); // end outer window clip
}

function drawTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  image: HTMLCanvasElement,
  sx0: number,
  sy0: number,
  sx1: number,
  sy1: number,
  sx2: number,
  sy2: number,
  dx0: number,
  dy0: number,
  dx1: number,
  dy1: number,
  dx2: number,
  dy2: number,
): void {
  const u1 = sx1 - sx0;
  const v1 = sy1 - sy0;
  const u2 = sx2 - sx0;
  const v2 = sy2 - sy0;
  const det = u1 * v2 - u2 * v1;
  if (Math.abs(det) < 1e-6) return;

  const p1 = dx1 - dx0;
  const q1 = dy1 - dy0;
  const p2 = dx2 - dx0;
  const q2 = dy2 - dy0;

  const a = (p1 * v2 - p2 * v1) / det;
  const c = (u1 * p2 - u2 * p1) / det;
  const e = dx0 - a * sx0 - c * sy0;
  const b = (q1 * v2 - q2 * v1) / det;
  const d = (u1 * q2 - u2 * q1) / det;
  const f = dy0 - b * sx0 - d * sy0;

  // Expand clip outward from triangle centroid by 0.65px to eliminate diagonal AA seams
  // while remaining cleanly masked by the outer projected rounded-rect clip.
  const cx = (dx0 + dx1 + dx2) / 3;
  const cy = (dy0 + dy1 + dy2) / 3;
  const expand = (px: number, py: number): [number, number] => {
    const vx = px - cx;
    const vy = py - cy;
    const len = Math.hypot(vx, vy) || 1;
    return [px + (vx / len) * 0.65, py + (vy / len) * 0.65];
  };
  const [ex0, ey0] = expand(dx0, dy0);
  const [ex1, ey1] = expand(dx1, dy1);
  const [ex2, ey2] = expand(dx2, dy2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ex0, ey0);
  ctx.lineTo(ex1, ey1);
  ctx.lineTo(ex2, ey2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
}

function traceProjectedRoundedRect(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  radius: number,
  project: (u: number, v: number) => { x: number; y: number },
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const halfW = Math.max(1, width / 2);
  const halfH = Math.max(1, height / 2);
  const steps = r > 0.5 ? 6 : 1;
  const corners: Array<{ cx: number; cy: number; start: number; end: number }> = [
    { cx: width - r, cy: r, start: -Math.PI / 2, end: 0 },
    { cx: width - r, cy: height - r, start: 0, end: Math.PI / 2 },
    { cx: r, cy: height - r, start: Math.PI / 2, end: Math.PI },
    { cx: r, cy: r, start: Math.PI, end: Math.PI * 1.5 },
  ];

  ctx.beginPath();
  let started = false;
  for (const corner of corners) {
    for (let i = 0; i <= steps; i++) {
      const angle = corner.start + ((corner.end - corner.start) * i) / steps;
      const lx = corner.cx + Math.cos(angle) * r;
      const ly = corner.cy + Math.sin(angle) * r;
      const p = project(lx / halfW - 1, ly / halfH - 1);
      if (!started) {
        ctx.moveTo(p.x, p.y);
        started = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.closePath();
}

/**
 * Renders one complete 60fps cinema stage frame onto `ctx`.
 */
export function renderStageFrame(
  ctx: CanvasRenderingContext2D,
  project: ScreenForgeProject,
  frame: CameraFrameState,
  canvasWidth: number,
  canvasHeight: number,
  media: StageMediaSources = {},
): StageFrameLayout {
  ctx.save();
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);

  // 1. Editorial Wallpaper
  drawWallpaper(ctx, project, canvasWidth, canvasHeight, media.wallpaperImg);

  // 2. Framed Window Geometry + Drop Shadow
  const layout = computeStageLayout(project, canvasWidth, canvasHeight);
  const bezel = resolveDeviceBezel(project.stage.windowFrame);
  const phone = bezel === "phone-frame";
  const unit = Math.min(canvasWidth, canvasHeight) / 720;
  const scaledRadius = phone ? layout.frameW * 0.115 : project.stage.cornerRadius * unit;
  const videoEl = maskedSource(ctx, project, frame.sourceMs, media.videoEl, media.sourceSample);

  const tilt = frame.tilt3d;
  const activeTilt = Boolean(
    tilt?.enabled && (Math.abs(tilt.pitchDeg) >= 0.02 || Math.abs(tilt.yawDeg) >= 0.02),
  );

  if (activeTilt && tilt) {
    // True perspective 3D card rendering: render card to reusable surface, then warp via subdivided perspective mesh
    const cardW = Math.max(2, Math.round(layout.frameW));
    const cardH = Math.max(2, Math.round(layout.frameH));
    const offCtx = cardSurface(ctx, cardW, cardH);
    offCtx.save();
    offCtx.resetTransform();
    offCtx.clearRect(0, 0, cardW, cardH);
    const localScaleX = cardW / Math.max(1, layout.frameW);
    const localScaleY = cardH / Math.max(1, layout.frameH);
    offCtx.scale(localScaleX, localScaleY);
    const localLayout: StageFrameLayout = {
      frameX: 0,
      frameY: 0,
      frameW: layout.frameW,
      frameH: layout.frameH,
      contentX: layout.contentX - layout.frameX,
      contentY: layout.contentY - layout.frameY,
      contentW: layout.contentW,
      contentH: layout.contentH,
      titleBarH: layout.titleBarH,
    };
    drawFramedWindowContents(offCtx, project, frame, localLayout, scaledRadius, videoEl);
    offCtx.restore();

    const pitchRad = (tilt.pitchDeg * Math.PI) / 180;
    const yawRad = (tilt.yawDeg * Math.PI) / 180;
    const fitScale = tilt.matrix.fitScale;
    const centerX = layout.frameX + layout.frameW / 2;
    const centerY = layout.frameY + layout.frameH / 2;
    const halfW = layout.frameW / 2;
    const halfH = layout.frameH / 2;
    const projectStage = (u: number, v: number) => {
      const p = projectTilt3DPoint(u, v, pitchRad, yawRad);
      return {
        x: centerX + p.x * halfW * fitScale,
        y: centerY + p.y * halfH * fitScale,
      };
    };

    // Dynamic perspective drop shadow offset opposite to tilt normal
    ctx.save();
    if (project.stage.shadowStrength > 0.01) {
      ctx.shadowColor = `rgba(0, 0, 0, ${(0.58 * project.stage.shadowStrength).toFixed(3)})`;
      ctx.shadowBlur = (48 + tilt.specularStrength * 10) * unit * project.stage.shadowStrength;
      ctx.shadowOffsetX = -tilt.yawDeg * 1.9 * unit * project.stage.shadowStrength;
      ctx.shadowOffsetY = (22 + tilt.pitchDeg * 1.4) * unit * project.stage.shadowStrength;
    }
    traceProjectedRoundedRect(ctx, layout.frameW, layout.frameH, scaledRadius, projectStage);
    ctx.fillStyle = "#0F131A";
    ctx.fill();
    ctx.restore();

    // Clipped subdivided perspective mesh
    ctx.save();
    traceProjectedRoundedRect(ctx, layout.frameW, layout.frameH, scaledRadius, projectStage);
    ctx.clip();
    const cols = 8;
    const rows = 6;
    for (let r = 0; r < rows; r++) {
      const v0 = -1 + (2 * r) / rows;
      const v1 = -1 + (2 * (r + 1)) / rows;
      const sy0 = (r * cardH) / rows;
      const sy1 = ((r + 1) * cardH) / rows;
      for (let c = 0; c < cols; c++) {
        const u0 = -1 + (2 * c) / cols;
        const u1 = -1 + (2 * (c + 1)) / cols;
        const sx0 = (c * cardW) / cols;
        const sx1 = ((c + 1) * cardW) / cols;

        const p00 = projectStage(u0, v0);
        const p10 = projectStage(u1, v0);
        const p11 = projectStage(u1, v1);
        const p01 = projectStage(u0, v1);

        drawTexturedTriangle(ctx, offCtx.canvas, sx0, sy0, sx1, sy0, sx1, sy1, p00.x, p00.y, p10.x, p10.y, p11.x, p11.y);
        drawTexturedTriangle(ctx, offCtx.canvas, sx0, sy0, sx1, sy1, sx0, sy1, p00.x, p00.y, p11.x, p11.y, p01.x, p01.y);
      }
    }

    // Subtle directional glass sheen sweep proportional to tilt specular intensity
    if (tilt.specularStrength > 0.02) {
      const cosA = Math.cos(tilt.highlightAngleRad);
      const sinA = Math.sin(tilt.highlightAngleRad);
      const sheen = ctx.createLinearGradient(
        centerX - cosA * halfW,
        centerY - sinA * halfH,
        centerX + cosA * halfW,
        centerY + sinA * halfH,
      );
      sheen.addColorStop(0, `rgba(255, 255, 255, ${(0.085 * tilt.specularStrength).toFixed(4)})`);
      sheen.addColorStop(0.45, "rgba(255, 255, 255, 0)");
      sheen.addColorStop(1, `rgba(0, 0, 0, ${(0.06 * tilt.specularStrength).toFixed(4)})`);
      ctx.fillStyle = sheen;
      ctx.fillRect(layout.frameX - 40, layout.frameY - 40, layout.frameW + 80, layout.frameH + 80);
    }
    ctx.restore();

    // Specular edge highlight rim aligned with tilt angle
    ctx.save();
    traceProjectedRoundedRect(ctx, layout.frameW, layout.frameH, scaledRadius, projectStage);
    const cosA = Math.cos(tilt.highlightAngleRad);
    const sinA = Math.sin(tilt.highlightAngleRad);
    const rimGrad = ctx.createLinearGradient(
      centerX - cosA * halfW,
      centerY - sinA * halfH,
      centerX + cosA * halfW,
      centerY + sinA * halfH,
    );
    const peakAlpha = clamp(0.16 + 0.48 * tilt.specularStrength, 0.14, 0.68);
    rimGrad.addColorStop(0, `rgba(255, 255, 255, ${peakAlpha.toFixed(3)})`);
    rimGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.14)");
    rimGrad.addColorStop(1, "rgba(255, 255, 255, 0.05)");
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = Math.max(1.2, 1.5 * unit);
    ctx.stroke();
    ctx.restore();
  } else {
    // Un-tilted fast path (zero overhead, bit-exact layout)
    ctx.save();
    if (project.stage.shadowStrength > 0.01) {
      ctx.shadowColor = `rgba(0, 0, 0, ${(0.55 * project.stage.shadowStrength).toFixed(3)})`;
      ctx.shadowBlur = 48 * unit * project.stage.shadowStrength;
      ctx.shadowOffsetY = 22 * unit * project.stage.shadowStrength;
    }
    roundRectPath(ctx, layout.frameX, layout.frameY, layout.frameW, layout.frameH, scaledRadius);
    ctx.fillStyle = "#0F131A";
    ctx.fill();
    ctx.restore();

    drawFramedWindowContents(ctx, project, frame, layout, scaledRadius, videoEl);

    // Crisp subtle hairline border on framed window
    roundRectPath(ctx, layout.frameX, layout.frameY, layout.frameW, layout.frameH, scaledRadius);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // 7. Webcam PiP Overlay
  drawWebcamPip(ctx, project, frame, canvasWidth, canvasHeight, media.webcamEl);

  // 8. Floating Keystroke HUD Pills (with smooth fade-in / fade-out envelope)
  drawKeystrokeHud(ctx, project, frame, canvasWidth, canvasHeight);

  // 9. Synchronized Captions
  drawCaptionPill(ctx, frame, canvasWidth, canvasHeight);

  ctx.restore();
  return layout;
}
