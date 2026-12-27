/** Browser-safe encoder plan. The local compositor supplies one RGBA frame per tick. */
import {
  type RenderPreset,
  type ScreenForgeProject,
  WALLPAPER_PRESETS,
  clamp,
  resolveOutputDimensions,
} from "../types/project.js";
import { FIXED_PHYSICS_HZ, iterateCameraFrames } from "../engine/spring-camera.js";
import { getTimelineDurationMs } from "../engine/timeline.js";

export type EncoderPreference = "auto" | "software" | "hardware";
export type AudioMastering = "off" | "podcast-16lufs" | "clean-voice";
export type H264Encoder = "libx264" | "h264_videotoolbox" | "h264_nvenc" | "h264_vaapi";
export type VideoEncoder = H264Encoder | "libvpx-vp9" | "gif";

export function renderSettings(encoder: unknown = "auto", audioMastering: unknown = "off") {
  if (encoder !== "auto" && encoder !== "software" && encoder !== "hardware") {
    throw new Error("Choose auto, software or hardware for the encoder.");
  }
  if (audioMastering !== "off" && audioMastering !== "podcast-16lufs" && audioMastering !== "clean-voice") {
    throw new Error("Choose off, podcast-16lufs or clean-voice for audio mastering.");
  }
  return { encoder: encoder as EncoderPreference, audioMastering: audioMastering as AudioMastering };
}

/** The probe and the actual job use identical upload and encoder settings. */
export function h264Settings(codec: H264Encoder, fourK: boolean) {
  const vaapi = codec === "h264_vaapi";
  return {
    device: vaapi ? ["-vaapi_device", "/dev/dri/renderD128"] : [],
    filter: vaapi ? "format=nv12,hwupload" : "format=yuv420p",
    options: codec === "libx264"
      ? ["-c:v", codec, "-preset", fourK ? "medium" : "fast", "-crf", fourK ? "16" : "18", "-pix_fmt", "yuv420p"]
      : ["-c:v", codec, ...(codec === "h264_videotoolbox" ? ["-allow_sw", "0"] : []),
        "-b:v", fourK ? "48M" : "14M"],
  };
}

export interface FfmpegPlanOptions {
  encoder?: EncoderPreference;
  audioMastering?: AudioMastering;
  preset?: RenderPreset;
  fps?: number;
  inputVideoPath?: string;
  outputPath?: string;
  palettePath?: string;
  /** Whether the input file includes an audio stream (default: false unless probed/specified) */
  hasAudio?: boolean;
  inputAudioPath?: string;
  /** @deprecated Every output frame now samples the full spring trajectory. */
  maxCameraKnots?: number;
  /** Explicitly render the built-in demo instead of reading a capture. */
  useSyntheticInput?: boolean;
}

export interface FfmpegPassSpec {
  name: string;
  args: string[];
  filterComplex: string;
}

export interface CompiledFfmpegPlan {
  encoder: EncoderPreference;
  videoEncoder: VideoEncoder;
  audioMastering: AudioMastering;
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
  frameCount: number;
  physicsHz: number;
  compositor: "canvas-rgba";
  segmentCount: number;
  outputPath: string;
  passes: FfmpegPassSpec[];
  cliCommand: string;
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
  options: FfmpegPlanOptions = {},
): string {
  const preset = options.preset ?? "1080p";
  const fps = options.fps ?? (preset === "gif" ? 15 : 60);
  const ext = preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4";
  const out = options.outputPath ?? `screenforge-export-${preset}.${ext}`;
  const parts = ["screenforge", "render", projectPath, "-o", out, "--res", preset, "--fps", String(fps)];
  if (options.encoder && preset !== "gif" && preset !== "webm") parts.push("--encoder", options.encoder);
  if (options.audioMastering && options.audioMastering !== "off" && preset !== "gif") parts.push("--audio-mastering", options.audioMastering);
  if (options.useSyntheticInput) parts.push("--synthetic");
  else if (options.inputVideoPath) {
    parts.push("--input", options.inputVideoPath);
  }
  return parts.map((p) => /[\s"]/.test(p) ? JSON.stringify(p) : p).join(" ");
}

/**
 * Compiles a full deterministic FFmpeg render plan (single-pass MP4/WebM or 2-pass Palette GIF).
 */
export function buildFfmpegRenderPlan(
  project: ScreenForgeProject,
  options: FfmpegPlanOptions = {},
  h264: H264Encoder = "libx264",
): CompiledFfmpegPlan {
  const { encoder, audioMastering } = renderSettings(options.encoder, options.audioMastering);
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
  const durationMs = Math.max(1, getTimelineDurationMs(project));
  const bgHex = resolveStageBgHex(project);

  const ext = preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4";
  const outputPath = options.outputPath ?? `${project.id}-${preset}.${ext}`;
  const palettePath = options.palettePath ?? `${outputPath}.palette.png`;
  const inputVideoPath = options.inputVideoPath ?? project.source.videoPath;
  const useSynthetic = options.useSyntheticInput ?? (!inputVideoPath && !project.source.assetId && project.source.syntheticDemo === true);
  const audioPath = options.inputAudioPath ?? project.audio.sourcePath ?? project.source.audioPath ?? inputVideoPath;
  const hasAudio = Boolean(options.hasAudio) && preset !== "gif";
  const segments = [...project.videoSegments].sort((a, b) => a.startMs - b.startMs);
  const frameCount = Math.ceil(durationMs * fps / 1000);
  let hasZoomAnimation = false;
  if (project.zoomClips.length) {
    for (const sample of iterateCameraFrames(project, fps)) {
      if (sample.scale > 1.001) {
        hasZoomAnimation = true;
        break;
      }
    }
  }

  const inputArgs = [
    "-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", `${dims.width}x${dims.height}`,
    "-framerate", String(fps), "-i", "pipe:0",
  ];
  const filterChains: string[] = ["[0:v]setsar=1[vstage]"];
  let audioOutLabel: string | null = null;
  if (hasAudio) {
    inputArgs.push("-i", audioPath ?? `${project.id}.mp4`);
    const labels: string[] = [];
    for (const [i, seg] of segments.entries()) {
      const duration = (seg.endMs - seg.startMs) / 1000;
      const gain = project.audio.muted || seg.muted ? 0 : project.audio.volume;
      const chain = [
        `atrim=start=${fmtNum(seg.sourceInMs / 1000, 6)}:duration=${fmtNum(duration * seg.speed, 6)}`,
        "asetpts=PTS-STARTPTS",
        buildAtempoChain(seg.speed),
        `volume=${fmtNum(gain)}`,
        `apad=whole_dur=${fmtNum(duration, 6)}`,
        `atrim=duration=${fmtNum(duration, 6)}`,
      ].filter(Boolean).join(",");
      labels.push(`[as${i}]`);
      filterChains.push(`[1:a:0]${chain}[as${i}]`);
    }
    if (labels.length > 1) {
      filterChains.push(`${labels.join("")}concat=n=${labels.length}:v=0:a=1[aout]`);
      audioOutLabel = "[aout]";
    } else {
      audioOutLabel = labels[0] ?? null;
    }
    if (audioOutLabel && audioMastering !== "off") {
      // Master the assembled programme once. Flush afftdn's 25 ms FFT delay
      // with silence, then remove exactly those leading samples at 48 kHz.
      const mastering = [
        "aresample=48000", "highpass=f=75",
        ...(audioMastering === "clean-voice" ? [
          "apad=pad_len=1200", "afftdn=nr=6:nf=-45", "atrim=start_sample=1200", "asetpts=PTS-STARTPTS",
          "agate=threshold=0.008:ratio=1.6:range=0.25:attack=5:release=160",
        ] : []),
        "loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=48000",
        `atrim=duration=${fmtNum(durationMs / 1000, 6)}`,
      ];
      filterChains.push(`${audioOutLabel}${mastering.join(",")}[master]`);
      audioOutLabel = "[master]";
    }
  }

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
    const settings = h264Settings(h264, preset === "4k");
    const filterComplex = [...filterChains, `[vstage]${settings.filter}[vout]`].join(";");
    const args = [
      "-y",
      ...settings.device,
      ...inputArgs,
      "-filter_complex",
      filterComplex,
      "-map",
      "[vout]",
      ...(audioOutLabel ? ["-map", audioOutLabel, "-c:a", "aac", "-b:a", "192k"] : ["-an"]),
      ...settings.options,
      "-movflags",
      "+faststart",
      outputPath,
    ];
    passes.push({ name: `mp4-${preset}`, filterComplex, args });
  }

  return {
    preset,
    fps,
    encoder,
    videoEncoder: preset === "webm" ? "libvpx-vp9" : preset === "gif" ? "gif" : h264,
    audioMastering: audioOutLabel ? audioMastering : "off",
    width: dims.width,
    height: dims.height,
    innerWidth,
    innerHeight,
    durationMs,
    backgroundHex: bgHex,
    hasZoomAnimation,
    cameraKnotCount: frameCount,
    physicsHz: FIXED_PHYSICS_HZ,
    frameCount,
    compositor: "canvas-rgba",
    segmentCount: segments.length,
    outputPath,
    passes,
    cliCommand: formatCliRenderCommand(`${project.id}.sforge.json`, {
      outputPath,
      preset,
      fps,
      inputVideoPath: useSynthetic ? undefined : options.inputVideoPath,
      useSyntheticInput: useSynthetic,
      encoder,
      audioMastering,
    }),
  };
}
