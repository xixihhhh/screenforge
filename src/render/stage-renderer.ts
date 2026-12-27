/**
 * 60fps Cinema Mastering Stage Canvas2D Compositor.
 *
 * Shared by Studio preview, browser WebM and local FFmpeg export.
 * 1. Curated editorial studio wallpapers (7 built-in + custom uploaded image)
 * 2. Browser, macOS, phone and minimal window frames + adjustable padding, radius & drop shadow
 * 3. Real 2nd-order spring camera viewport crop (`frame.viewport`, zero black-edge leaks)
 * 4. Subtle velocity-coupled directional motion blur trails
 * 5. Smooth cursor + animated vermilion click ripple rings
 * 6. Configurable Webcam PiP (circle / squircle / rounded + auto-shrink on zoom)
 * 7. Crisp floating warm-amber Keystroke HUD pills (`⌘ K`, `⇧ ⌘ P`)
 * 8. Synchronized subtitle captions
 */
import type { CameraFrameState } from "../engine/spring-camera.js";
import {
  type ScreenForgeProject,
  type RedactionMask,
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

function sourceSurface(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const existing = sourceSurfaces.get(ctx);
  if (existing && existing.canvas.width === width && existing.canvas.height === height) return existing;
  // Browser canvas, or the caller's compatible native Canvas2D implementation.
  const canvas = ctx.canvas.ownerDocument
    ? ctx.canvas.ownerDocument.createElement("canvas")
    : new (ctx.canvas.constructor as new (w: number, h: number) => HTMLCanvasElement)(width, height);
  canvas.width = width;
  canvas.height = height;
  const surface = canvas.getContext("2d");
  if (!surface) throw new Error("Cannot prepare the masked frame. Rendering stopped.");
  sourceSurfaces.set(ctx, surface);
  return surface;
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
  const style = project.stage.windowFrame;
  if (style === "phone") {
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
  const titleBarH = Math.min(availW / 6, availH * srcAspect / (6 + srcAspect),
    unit * (style === "macos" ? 0.036 : style === "browser" ? 0.052 : style === "minimal" ? 0.012 : 0));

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
  frame: CameraFrameState,
  width: number,
  height: number,
): void {
  if (frame.activeKeystrokes.length === 0) return;
  const clip = frame.activeKeystrokes[frame.activeKeystrokes.length - 1]!;
  const keys = clip.keys.length > 0 ? clip.keys : [clip.label];

  const fontSize = Math.max(13, Math.round(height * 0.028));
  const keyH = Math.round(fontSize * 1.65);
  const padX = Math.round(fontSize * 0.65);
  const gap = Math.round(fontSize * 0.4);

  ctx.save();
  ctx.font = `700 ${fontSize}px 'JetBrains Mono', 'SF Mono', monospace`;
  const keyWidths = keys.map((k) => Math.max(keyH, Math.ceil(ctx.measureText(k).width + padX * 1.4)));
  const keysTotalW = keyWidths.reduce((a, b) => a + b, 0) + gap * Math.max(0, keys.length - 1);

  const hasSubLabel = Boolean(clip.label && clip.label !== keys.join(" "));
  const subFontSize = Math.max(11, Math.round(fontSize * 0.72));
  ctx.font = `500 ${subFontSize}px Inter, -apple-system, sans-serif`;
  const subW = hasSubLabel ? Math.ceil(ctx.measureText(clip.label).width + padX * 1.4) : 0;

  const pillW = keysTotalW + subW + padX * 2;
  const pillH = keyH + Math.round(fontSize * 0.72);
  const margin = Math.max(16, Math.round(height * 0.04));

  let x = (width - pillW) / 2;
  let y = height - pillH - margin - (frame.activeCaption ? Math.round(height * 0.072) : 0);
  if (clip.position === "bottom-left") {
    x = margin;
  } else if (clip.position === "bottom-right") {
    x = width - pillW - margin;
  } else if (clip.position === "top-center") {
    y = margin;
  }

  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 6;
  roundRectPath(ctx, x, y, pillW, pillH, 12);
  ctx.fillStyle = "rgba(15, 18, 25, 0.92)";
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(245, 158, 11, 0.65)";
  ctx.stroke();

  let cursorX = x + padX;
  const keyY = y + (pillH - keyH) / 2;
  keys.forEach((keyText, idx) => {
    const kw = keyWidths[idx]!;
    roundRectPath(ctx, cursorX, keyY, kw, keyH, 7);
    ctx.fillStyle = "#1F2533";
    ctx.fill();
    ctx.strokeStyle = "#F59E0B";
    ctx.lineWidth = 1.25;
    ctx.stroke();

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
    ctx.fillText(clip.label, cursorX + padX * 0.4, y + pillH / 2 + 0.5);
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
  const phone = project.stage.windowFrame === "phone";
  const unit = Math.min(canvasWidth, canvasHeight) / 720;
  const scaledRadius = phone ? layout.frameW * 0.115 : project.stage.cornerRadius * unit;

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

  // Clip window exterior
  ctx.save();
  roundRectPath(ctx, layout.frameX, layout.frameY, layout.frameW, layout.frameH, scaledRadius);
  ctx.clip();

  // 3. Optional Window Bezel Titlebar
  if (phone) {
    const { frameX: x, frameY: y, frameW: w, frameH: h } = layout;
    const rim = ctx.createLinearGradient(x, y, x + w, y + h);
    ["#bfc5d0", "#4a515e", "#d8dce1", "#535865", "#929cac"].forEach((color, i) => rim.addColorStop(i / 4, color));
    ctx.fillStyle = rim;
    ctx.fillRect(x, y, w, h);
    roundRectPath(ctx, x + w * 0.009, y + w * 0.009, w * 0.982, h - w * 0.018, w * 0.106);
    ctx.fillStyle = "#090b10";
    ctx.fill();
    roundRectPath(ctx, x + w * 0.39, y + w * 0.028, w * 0.22, w * 0.035, w * 0.018);
    ctx.fillStyle = "#1d222c";
    ctx.fill();
    ctx.fillStyle = "#465578";
    ctx.beginPath();
    ctx.arc(x + w * 0.58, y + w * 0.045, w * 0.009, 0, Math.PI * 2);
    ctx.fill();
    roundRectPath(ctx, x + w * 0.35, y + h - w * 0.047, w * 0.30, w * 0.009, w * 0.005);
    ctx.fillStyle = "#c4c8d1";
    ctx.fill();
  } else if (project.stage.windowFrame === "browser") {
    const { frameX: x, frameY: y, frameW: w, titleBarH: h } = layout;
    ctx.fillStyle = "#242932";
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = h * 0.038;
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.strokeStyle = "#bdc4cf";
    for (const [i, dir] of [-1, 1].entries()) {
      const cx = x + h * (0.55 + i * 0.63);
      ctx.beginPath();
      ctx.moveTo(cx - dir * h * 0.13, y + h * 0.37);
      ctx.lineTo(cx + dir * h * 0.01, y + h * 0.5);
      ctx.lineTo(cx - dir * h * 0.13, y + h * 0.63);
      ctx.stroke();
    }
    roundRectPath(ctx, x + h * 1.7, y + h * 0.18, w - h * 2.6, h * 0.64, h * 0.32);
    ctx.fillStyle = "#121720";
    ctx.fill();
    ctx.fillStyle = "#c7cdd8";
    ctx.font = `500 ${h * 0.30}px Inter, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(project.stage.windowTitle || project.name, x + w / 2 + h * 0.4, y + h / 2, w - h * 3.3);
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.arc(x + w - h * 0.45, y + h * (0.5 + 0.11 * i), h * 0.029, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (project.stage.windowFrame === "macos" && layout.titleBarH > 0) {
    ctx.fillStyle = "#191E28";
    ctx.fillRect(layout.frameX, layout.frameY, layout.frameW, layout.titleBarH);
    ctx.fillStyle = "#262E3E";
    ctx.fillRect(layout.frameX, layout.frameY + layout.titleBarH - 1, layout.frameW, 1);

    const dotR = layout.titleBarH * 0.165;
    const dotY = layout.frameY + layout.titleBarH / 2;
    const dotStart = layout.frameX + layout.titleBarH * 0.65;
    const dotStep = dotR * 3.1;
    const colors = ["#FF5F56", "#FFBD2E", "#27C93F"];
    colors.forEach((col, i) => {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(dotStart + i * dotStep, dotY, dotR, 0, Math.PI * 2);
      ctx.fill();
    });

    const title = project.stage.windowTitle || project.name;
    ctx.fillStyle = "#9BA5B8";
    ctx.font = `500 ${layout.titleBarH * 0.36}px Inter, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, layout.frameX + layout.frameW / 2, dotY, layout.frameW - layout.titleBarH * 4);
  } else if (project.stage.windowFrame === "minimal" && layout.titleBarH > 0) {
    ctx.fillStyle = "#1D222E";
    ctx.fillRect(layout.frameX, layout.frameY, layout.frameW, layout.titleBarH);
  }

  // 4. Clipped Content Viewport with 2nd-Order Spring Camera Transform
  ctx.save();
  ctx.beginPath();
  if (phone) roundRectPath(ctx, layout.contentX, layout.contentY, layout.contentW, layout.contentH, layout.frameW * 0.037);
  else ctx.rect(layout.contentX, layout.contentY, layout.contentW, layout.contentH);
  ctx.clip();

  const { viewport } = frame;
  const videoEl = maskedSource(ctx, project, frame.sourceMs, media.videoEl, media.sourceSample);
  const source = sourceSize(videoEl);
  const drawSourcePass = (offsetXNorm: number, offsetYNorm: number, alpha: number) => {
    ctx.save();
    ctx.globalAlpha = alpha;
    if (videoEl && source) {
      const { width: vw, height: vh } = source;
      const sx = clamp(viewport.x + offsetXNorm, 0, 1 - viewport.width) * vw;
      const sy = clamp(viewport.y + offsetYNorm, 0, 1 - viewport.height) * vh;
      const sw = viewport.width * vw;
      const sh = viewport.height * vh;
      ctx.drawImage(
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
      // Transform canvas so normalized [viewport.x..viewport.x+viewport.width] maps directly to content rect!
      const scaleX = layout.contentW / (viewport.width * 1920);
      const scaleY = layout.contentH / (viewport.height * 1080);
      const vx = clamp(viewport.x + offsetXNorm, 0, 1 - viewport.width);
      const vy = clamp(viewport.y + offsetYNorm, 0, 1 - viewport.height);
      ctx.translate(layout.contentX - vx * 1920 * scaleX, layout.contentY - vy * 1080 * scaleY);
      ctx.scale(scaleX, scaleY);
      drawSyntheticSaasScreen(ctx, 1920, 1080, frame.sourceMs);
    }
    ctx.restore();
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

  // 5. Click Ripple Rings (Vermilion `#FF4D2E`)
  for (const ripple of frame.activeRipples) {
    const pos = mapSourceToStage(ripple.x, ripple.y);
    const radiusPx = ripple.radiusNorm * layout.contentW * Math.sqrt(frame.scale);
    ctx.save();
    ctx.strokeStyle = project.stage.clickRippleColor || "#FF4D2E";
    ctx.globalAlpha = ripple.opacity * 0.9;
    ctx.lineWidth = Math.max(2, layout.contentW * 0.003);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radiusPx, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = ripple.opacity * 0.24;
    ctx.fillStyle = project.stage.clickRippleColor || "#FF4D2E";
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radiusPx * 0.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 6. Smoothed Cinema Cursor
  if (frame.cursor.visible) {
    const curPos = mapSourceToStage(frame.cursor.x, frame.cursor.y);
    const responsiveCursorScale =
      project.stage.cursorScale * Math.max(0.65, layout.contentW / 1080) * Math.min(1.25, Math.sqrt(frame.scale));
    drawCursorVector(ctx, curPos.x, curPos.y, responsiveCursorScale, frame.cursor.pressed);
  }

  ctx.restore(); // end content clip
  ctx.restore(); // end outer window clip

  // Crisp subtle hairline border on framed window
  roundRectPath(ctx, layout.frameX, layout.frameY, layout.frameW, layout.frameH, scaledRadius);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  ctx.stroke();

  // 7. Webcam PiP Overlay
  drawWebcamPip(ctx, project, frame, canvasWidth, canvasHeight, media.webcamEl);

  // 8. Floating Keystroke HUD Pills
  drawKeystrokeHud(ctx, frame, canvasWidth, canvasHeight);

  // 9. Synchronized Captions
  drawCaptionPill(ctx, frame, canvasWidth, canvasHeight);

  ctx.restore();
  return layout;
}
