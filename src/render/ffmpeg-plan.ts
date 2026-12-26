/**
 * Pure FFmpeg Filtergraph & Multi-Pass Render Plan Compiler.
 *
 * Compiles ScreenForge 5-track timelines + 2nd-order spring camera paths + stage framing
 * + audio silence cuts into executable FFmpeg arguments for:
 * - `1080p` H.264 MP4 (`libx264`, `yuv420p`, `+faststart`)
 * - `4k` 60fps H.264 MP4 mastering (`3840x2160` for 16:9)
 * - `webm` VP9 + Opus
 * - `gif` 2-Pass Palette GIF (`palettegen` -> `paletteuse` Bayer dithering)
 *
 * 100% browser-safe — zero Node imports! Can be used offline in browser Studio to display
 * and copy exact CLI/FFmpeg render commands, and consumed by `ffmpeg-renderer.ts` on Node.
 */
import {
  type RenderPreset,
  type ScreenForgeProject,
  WALLPAPER_PRESETS,
  clamp,
  resolveOutputDimensions,
} from "../types/project.js";
import { evaluateCameraTimeline } from "../engine/spring-camera.js";
import { getTimelineDurationMs } from "../engine/timeline.js";

export interface FfmpegPlanOptions {
  preset?: RenderPreset;
  fps?: number;
  inputVideoPath?: string;
  outputPath?: string;
  palettePath?: string;
  /** Whether the input file includes an audio stream (default: false unless probed/specified) */
  hasAudio?: boolean;
  /** Max piecewise knots for FFmpeg zoompan expression (default: 28 for clean parser budget) */
  maxCameraKnots?: number;
  /** Optional synthetic lavfi input (`testsrc2`) when rendering demo without a capture video */
  useSyntheticInput?: boolean;
}

export interface FfmpegPassSpec {
  name: string;
  args: string[];
  filterComplex: string;
}

export interface CompiledFfmpegPlan {
  preset: RenderPreset;
  fps: number;
  width: number;
  height: number;
  innerWidth: number;
  innerHeight: number;
  durationMs: number;
  backgroundHex: string;
  hasZoomAnimation: boolean;
  cameraKnotCount: number;
  segmentCount: number;
  outputPath: string;
  passes: FfmpegPassSpec[];
  cliCommand: string;
}

interface CameraKnot {
  tSec: number;
  scale: number;
  vx: number;
  vy: number;
}

function toEven(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

function fmtNum(n: number, digits = 4): string {
  const factor = 10 ** digits;
  const rounded = Math.round(n * factor) / factor;
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

function resolveStageBgHex(project: ScreenForgeProject): string {
  const raw =
    project.stage.backgroundHex ||
    WALLPAPER_PRESETS[project.stage.wallpaperPreset]?.backgroundHex ||
    "#151820";
  const cleaned = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `0x${cleaned.toUpperCase()}`;
  }
  return "0x151820";
}

/**
 * Samples & adaptively decimates the spring camera trajectory into a bounded list of knots
 * so FFmpeg's expression evaluator executes smoothly with O(1) recursion depth.
 */
function sampleCameraKnots(project: ScreenForgeProject, maxKnots: number): CameraKnot[] {
  const sampleFps = 12;
  const frames = evaluateCameraTimeline(project, sampleFps);
  if (frames.length === 0) {
    return [{ tSec: 0, scale: 1, vx: 0, vy: 0 }];
  }

  const allKnots: CameraKnot[] = frames.map((f) => ({
    tSec: f.timelineMs / 1000,
    scale: f.scale,
    vx: f.viewport.x,
    vy: f.viewport.y,
  }));

  if (allKnots.length <= maxKnots) {
    return allKnots;
  }

  // Uniformly downsample while preserving first & last knots
  const out: CameraKnot[] = [];
  const step = (allKnots.length - 1) / (maxKnots - 1);
  for (let i = 0; i < maxKnots; i++) {
    const idx = Math.min(allKnots.length - 1, Math.round(i * step));
    out.push(allKnots[idx]!);
  }
  return out;
}

/**
 * Builds a flat (non-nested) piecewise-linear FFmpeg expression over time variable `T = on/fps`.
 */
function buildPiecewiseExpr(
  knots: readonly CameraKnot[],
  getter: (k: CameraKnot) => number,
  fps: number,
  fallbackValue: number,
): string {
  if (knots.length === 0) return fmtNum(fallbackValue);
  if (knots.length === 1) return fmtNum(getter(knots[0]!));

  // Check if constant across timeline
  const firstVal = getter(knots[0]!);
  const isConstant = knots.every((k) => Math.abs(getter(k) - firstVal) < 0.0015);
  if (isConstant) return fmtNum(firstVal);

  const tVar = `(on/${fps})`;
  const terms: string[] = [];

  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i]!;
    const b = knots[i + 1]!;
    const dt = b.tSec - a.tSec;
    if (dt <= 1e-4) continue;
    const va = getter(a);
    const vb = getter(b);
    const slope = (vb - va) / dt;
    const cond =
      i === knots.length - 2
        ? `gte(${tVar},${fmtNum(a.tSec, 3)})`
        : `gte(${tVar},${fmtNum(a.tSec, 3)})*lt(${tVar},${fmtNum(b.tSec, 3)})`;
    const valExpr =
      Math.abs(slope) < 1e-4
        ? fmtNum(va)
        : `(${fmtNum(va)}+(${fmtNum(slope)})*(${tVar}-${fmtNum(a.tSec, 3)}))`;
    terms.push(`${cond}*${valExpr}`);
  }

  if (terms.length === 0) return fmtNum(fallbackValue);
  return terms.join("+");
}

function buildAtempoChain(speed: number): string {
  // FFmpeg atempo supports [0.5, 2.0] per stage; chain safely for wider speeds
  let remaining = clamp(speed, 0.25, 8.0);
  const filters: string[] = [];
  while (remaining > 2.0 + 1e-4) {
    filters.push("atempo=2.0");
    remaining /= 2.0;
  }
  while (remaining < 0.5 - 1e-4) {
    filters.push("atempo=0.5");
    remaining *= 2.0;
  }
  if (Math.abs(remaining - 1.0) > 1e-3) {
    filters.push(`atempo=${fmtNum(remaining, 3)}`);
  }
  return filters.join(",");
}

export function formatCliRenderCommand(
  projectPath: string,
  options: { outputPath?: string; preset?: RenderPreset; fps?: number; inputVideoPath?: string } = {},
): string {
  const preset = options.preset ?? "1080p";
  const fps = options.fps ?? (preset === "gif" ? 15 : 60);
  const ext = preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4";
  const out = options.outputPath ?? `screenforge-export-${preset}.${ext}`;
  const parts = ["screenforge", "render", projectPath, "-o", out, "--res", preset, "--fps", String(fps)];
  if (options.inputVideoPath) {
    parts.push("--input", options.inputVideoPath);
  }
  return parts.join(" ");
}

/**
 * Compiles a full deterministic FFmpeg render plan (single-pass MP4/WebM or 2-pass Palette GIF).
 */
export function buildFfmpegRenderPlan(
  project: ScreenForgeProject,
  options: FfmpegPlanOptions = {},
): CompiledFfmpegPlan {
  const preset: RenderPreset = options.preset ?? "1080p";
  const fps = clamp(
    Math.round(options.fps ?? (preset === "gif" ? 15 : project.source.fps || 60)),
    8,
    60,
  );
  const dims = resolveOutputDimensions(project.stage.aspectRatio, preset);
  const paddingFrac = clamp(project.stage.paddingPct, 0, 24) / 100;
  const innerWidth = toEven(dims.width * (1 - paddingFrac * 2));
  const innerHeight = toEven(dims.height * (1 - paddingFrac * 2));
  const durationMs = Math.max(200, getTimelineDurationMs(project));
  const durationSec = durationMs / 1000;
  const bgHex = resolveStageBgHex(project);

  const ext = preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4";
  const outputPath = options.outputPath ?? `${project.id}-${preset}.${ext}`;
  const palettePath = options.palettePath ?? `${outputPath}.palette.png`;
  const inputVideoPath = options.inputVideoPath ?? project.source.videoPath ?? `${project.id}.mp4`;
  const useSynthetic = Boolean(options.useSyntheticInput);
  const hasAudio = Boolean(options.hasAudio) && !useSynthetic && preset !== "gif" && !project.audio.muted;

  const segments = [...project.videoSegments].sort((a, b) => a.startMs - b.startMs);
  const maxKnots = clamp(options.maxCameraKnots ?? 28, 4, 48);
  const knots = sampleCameraKnots(project, maxKnots);
  const hasZoomAnimation = knots.some((k) => k.scale > 1.015);

  const filterChains: string[] = [];

  // 1. Cut & speed-remap video segments (and audio if present)
  const needsTrimConcat =
    segments.length > 1 ||
    (segments.length === 1 &&
      (segments[0]!.sourceInMs > 0 ||
        Math.abs(segments[0]!.speed - 1) > 0.001 ||
        segments[0]!.endMs < project.source.durationMs));

  let videoSourceLabel = "[0:v]";
  let audioOutLabel: string | null = null;

  if (needsTrimConcat && segments.length > 0) {
    const vLabels: string[] = [];
    const aLabels: string[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      const segDurSec = Math.max(0.05, (seg.endMs - seg.startMs) / 1000);
      const startSec = Math.max(0, seg.sourceInMs / 1000);
      const endSec = startSec + segDurSec * seg.speed;
      const ptsSpeed = fmtNum(1 / seg.speed, 4);
      filterChains.push(
        `[0:v]trim=start=${fmtNum(startSec, 3)}:end=${fmtNum(endSec, 3)},setpts=(PTS-STARTPTS)*${ptsSpeed}[vs${i}]`,
      );
      vLabels.push(`[vs${i}]`);

      if (hasAudio) {
        const atempo = buildAtempoChain(seg.speed);
        const vol = seg.muted ? "volume=0" : `volume=${fmtNum(project.audio.volume, 2)}`;
        const audioOps = [
          `atrim=start=${fmtNum(startSec, 3)}:end=${fmtNum(endSec, 3)}`,
          "asetpts=PTS-STARTPTS",
          atempo,
          vol,
        ].filter(Boolean);
        filterChains.push(`[0:a]${audioOps.join(",")}[as${i}]`);
        aLabels.push(`[as${i}]`);
      }
    }

    if (vLabels.length === 1) {
      videoSourceLabel = vLabels[0]!;
      if (hasAudio) audioOutLabel = aLabels[0]!;
    } else {
      filterChains.push(`${vLabels.join("")}concat=n=${vLabels.length}:v=1:a=0[vcat]`);
      videoSourceLabel = "[vcat]";
      if (hasAudio) {
        filterChains.push(`${aLabels.join("")}concat=n=${aLabels.length}:v=0:a=1[acat]`);
        audioOutLabel = "[acat]";
      }
    }
  } else if (hasAudio) {
    filterChains.push(`[0:a]volume=${fmtNum(project.audio.volume, 2)}[aout]`);
    audioOutLabel = "[aout]";
  }

  // 2. Normalize capture into inner stage frame & apply 2nd-order spring camera zoompan
  filterChains.push(
    `${videoSourceLabel}fps=${fps},scale=${innerWidth}:${innerHeight}:force_original_aspect_ratio=decrease,pad=${innerWidth}:${innerHeight}:(ow-iw)/2:(oh-ih)/2:color=${bgHex},setsar=1[vnorm]`,
  );

  if (hasZoomAnimation) {
    const zExpr = `max(1,${buildPiecewiseExpr(knots, (k) => k.scale, fps, 1)})`;
    const vxExpr = buildPiecewiseExpr(knots, (k) => k.vx, fps, 0);
    const vyExpr = buildPiecewiseExpr(knots, (k) => k.vy, fps, 0);
    const xExpr = `clip(iw*(${vxExpr}),0,iw-iw/zoom)`;
    const yExpr = `clip(ih*(${vyExpr}),0,ih-ih/zoom)`;
    filterChains.push(
      `[vnorm]zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${innerWidth}x${innerHeight}:fps=${fps}[vcam]`,
    );
  } else {
    filterChains.push(`[vnorm]null[vcam]`);
  }

  // 3. Stage wallpaper backdrop + centered framing composite
  const padX = Math.floor((dims.width - innerWidth) / 2);
  const padY = Math.floor((dims.height - innerHeight) / 2);
  if (padX > 0 || padY > 0) {
    filterChains.push(
      `color=c=${bgHex}:s=${dims.width}x${dims.height}:r=${fps}:d=${fmtNum(durationSec + 0.25, 3)}[vbg]`,
    );
    filterChains.push(`[vbg][vcam]overlay=x=${padX}:y=${padY}:shortest=1[vstage]`);
  } else {
    filterChains.push(`[vcam]null[vstage]`);
  }

  const inputArgs = useSynthetic
    ? [
        "-f",
        "lavfi",
        "-i",
        `testsrc2=size=${Math.min(1280, innerWidth)}x${Math.min(720, innerHeight)}:rate=${fps}:duration=${fmtNum(durationSec, 3)}`,
      ]
    : ["-i", inputVideoPath];

  const passes: FfmpegPassSpec[] = [];

  if (preset === "gif") {
    // Pass 1: Generate optimal 256-color diff-mode palette
    const pass1Filter = [...filterChains, `[vstage]palettegen=max_colors=256:stats_mode=diff[pal]`].join(";");
    passes.push({
      name: "gif-palettegen",
      filterComplex: pass1Filter,
      args: [
        "-y",
        ...inputArgs,
        "-filter_complex",
        pass1Filter,
        "-map",
        "[pal]",
        "-frames:v",
        "1",
        "-update",
        "1",
        palettePath,
      ],
    });

    // Pass 2: Apply palette with Bayer dithering for crisp UI text & motion
    const pass2Filter = [
      ...filterChains,
      `[vstage][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle[vgif]`,
    ].join(";");
    passes.push({
      name: "gif-paletteuse",
      filterComplex: pass2Filter,
      args: [
        "-y",
        ...inputArgs,
        "-i",
        palettePath,
        "-filter_complex",
        pass2Filter,
        "-map",
        "[vgif]",
        "-loop",
        "0",
        outputPath,
      ],
    });
  } else if (preset === "webm") {
    const filterComplex = [...filterChains, `[vstage]format=yuv420p[vout]`].join(";");
    const args = [
      "-y",
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[vout]",
      ...(audioOutLabel ? ["-map", audioOutLabel, "-c:a", "libopus", "-b:a", "128k"] : ["-an"]),
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "30",
      "-b:v",
      "0",
      "-deadline",
      "good",
      "-cpu-used",
      "4",
      outputPath,
    ];
    passes.push({ name: "webm-encode", filterComplex, args });
  } else {
    // 1080p or 4k MP4 mastering
    const filterComplex = [...filterChains, `[vstage]format=yuv420p[vout]`].join(";");
    const crf = preset === "4k" ? "16" : "18";
    const speedPreset = preset === "4k" ? "medium" : "fast";
    const args = [
      "-y",
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[vout]",
      ...(audioOutLabel ? ["-map", audioOutLabel, "-c:a", "aac", "-b:a", "192k"] : ["-an"]),
      "-c:v",
      "libx264",
      "-preset",
      speedPreset,
      "-crf",
      crf,
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outputPath,
    ];
    passes.push({ name: `mp4-${preset}`, filterComplex, args });
  }

  return {
    preset,
    fps,
    width: dims.width,
    height: dims.height,
    innerWidth,
    innerHeight,
    durationMs,
    backgroundHex: bgHex,
    hasZoomAnimation,
    cameraKnotCount: knots.length,
    segmentCount: segments.length,
    outputPath,
    passes,
    cliCommand: formatCliRenderCommand(`${project.id}.sforge.json`, {
      outputPath,
      preset,
      fps,
      inputVideoPath: useSynthetic ? undefined : options.inputVideoPath,
    }),
  };
}
