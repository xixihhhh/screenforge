/**
 * Real Local FFmpeg 4K 60fps MP4, WebM & 2-Pass Palette GIF Renderer.
 *
 * Executes compiled plans from `ffmpeg-plan.ts` via child_process `spawn("ffmpeg")`,
 * probes media inputs via `ffprobe`, parses `-progress pipe:1` for live percentage updates,
 * and cleans up temporary palette artifacts cleanly.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { type RenderPreset, type ScreenForgeProject, clamp } from "../types/project.js";
import {
  type CompiledFfmpegPlan,
  type FfmpegPlanOptions,
  buildFfmpegRenderPlan,
} from "./ffmpeg-plan.js";

export interface FfmpegAvailability {
  available: boolean;
  version: string | null;
  binary: string;
}

export interface MediaProbeInfo {
  hasVideo: boolean;
  hasAudio: boolean;
  width: number;
  height: number;
  durationSec: number;
  fps: number;
}

export interface RenderProgressEvent {
  passIndex: number;
  passCount: number;
  passName: string;
  progress: number;
  outTimeMs: number;
  frame: number;
}

export interface RenderExecutionOptions extends Omit<FfmpegPlanOptions, "hasAudio"> {
  ffmpegBin?: string;
  ffprobeBin?: string;
  hasAudio?: boolean;
  dryRun?: boolean;
  onProgress?: (event: RenderProgressEvent) => void;
}

export interface RenderExecutionResult {
  plan: CompiledFfmpegPlan;
  outputPath: string;
  bytesWritten: number;
  elapsedMs: number;
  dryRun: boolean;
  probedOutput?: MediaProbeInfo | null;
}

function runCapture(
  binary: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      resolvePromise({ code: 127, stdout, stderr: err.message });
    });
    child.on("close", (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function checkFfmpegAvailability(
  ffmpegBin = "ffmpeg",
): Promise<FfmpegAvailability> {
  const res = await runCapture(ffmpegBin, ["-version"]);
  if (res.code !== 0) {
    return { available: false, version: null, binary: ffmpegBin };
  }
  const firstLine = res.stdout.split(/\r?\n/)[0]?.trim() ?? "";
  const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
  return {
    available: true,
    version: match ? match[1]! : firstLine || "detected",
    binary: ffmpegBin,
  };
}

export async function probeMedia(
  mediaPath: string,
  ffprobeBin = "ffprobe",
): Promise<MediaProbeInfo | null> {
  if (!existsSync(mediaPath)) return null;
  const res = await runCapture(ffprobeBin, [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    mediaPath,
  ]);
  if (res.code !== 0 || !res.stdout.trim()) return null;

  try {
    const parsed = JSON.parse(res.stdout) as {
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
      }>;
      format?: { duration?: string };
    };
    const streams = parsed.streams ?? [];
    const vStream = streams.find((s) => s.codec_type === "video");
    const aStream = streams.find((s) => s.codec_type === "audio");

    let fps = 30;
    const rateStr = vStream?.avg_frame_rate || vStream?.r_frame_rate || "30/1";
    const [numStr, denStr] = rateStr.split("/");
    const num = Number(numStr);
    const den = Number(denStr ?? "1");
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      fps = Math.round((num / den) * 100) / 100;
    }

    return {
      hasVideo: Boolean(vStream),
      hasAudio: Boolean(aStream),
      width: Number(vStream?.width ?? 0),
      height: Number(vStream?.height ?? 0),
      durationSec: Number(parsed.format?.duration ?? 0),
      fps,
    };
  } catch {
    return null;
  }
}

/**
 * Generates a real synthetic MP4 test video via local FFmpeg (`testsrc2` + optional sine tone),
 * used for automated tests and local demo rendering when no raw screen capture file exists.
 */
export async function generateSyntheticTestVideo(
  outputPath: string,
  options: {
    width?: number;
    height?: number;
    fps?: number;
    durationSec?: number;
    withAudio?: boolean;
    ffmpegBin?: string;
  } = {},
): Promise<string> {
  const absOut = resolve(outputPath);
  mkdirSync(dirname(absOut), { recursive: true });
  const width = options.width ?? 640;
  const height = options.height ?? 360;
  const fps = options.fps ?? 30;
  const durationSec = options.durationSec ?? 2.0;
  const ffmpegBin = options.ffmpegBin ?? "ffmpeg";

  const args: string[] = [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${width}x${height}:rate=${fps}:duration=${durationSec}`,
  ];
  if (options.withAudio) {
    args.push("-f", "lavfi", "-i", `sine=frequency=440:duration=${durationSec}`);
  }
  args.push(
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    ...(options.withAudio ? ["-c:a", "aac", "-shortest"] : ["-an"]),
    absOut,
  );

  const res = await runCapture(ffmpegBin, args);
  if (res.code !== 0) {
    throw new Error(`Failed to generate synthetic test video: ${res.stderr.slice(-500)}`);
  }
  return absOut;
}

function runFfmpegPassWithProgress(
  ffmpegBin: string,
  passArgs: string[],
  durationMs: number,
  passIndex: number,
  passCount: number,
  passName: string,
  onProgress?: (event: RenderProgressEvent) => void,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = ["-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", ...passArgs];
    const child = spawn(ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let stdoutBuf = "";
    let latestFrame = 0;
    let latestOutTimeMs = 0;

    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        if (key === "frame") {
          const parsed = Number(val);
          if (Number.isFinite(parsed)) latestFrame = parsed;
        } else if (key === "out_time_us" || key === "out_time_ms") {
          const parsed = Number(val);
          if (Number.isFinite(parsed) && parsed >= 0) {
            latestOutTimeMs = parsed / 1000;
          }
        } else if (key === "progress") {
          const passFrac =
            val === "end" ? 1 : clamp(latestOutTimeMs / Math.max(100, durationMs), 0, 0.99);
          const overallPct = Math.round(((passIndex + passFrac) / passCount) * 100);
          onProgress?.({
            passIndex,
            passCount,
            passName,
            progress: clamp(overallPct, 0, 100),
            outTimeMs: Math.round(latestOutTimeMs),
            frame: latestFrame,
          });
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      rejectPromise(new Error(`Failed to spawn ${ffmpegBin}: ${err.message}`));
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(
          new Error(`FFmpeg pass '${passName}' exited with code ${code}: ${stderr.slice(-800)}`),
        );
      }
    });
  });
}

/**
 * Compiles and executes a real local FFmpeg render (`1080p`, `4k`, `webm`, or 2-pass `gif`).
 */
export async function renderProjectWithFfmpeg(
  project: ScreenForgeProject,
  options: RenderExecutionOptions = {},
): Promise<RenderExecutionResult> {
  const startedAt = Date.now();
  const ffmpegBin = options.ffmpegBin ?? "ffmpeg";
  const ffprobeBin = options.ffprobeBin ?? "ffprobe";
  const preset: RenderPreset = options.preset ?? "1080p";
  const absOutput = resolve(
    options.outputPath ?? `${project.id}-${preset}.${preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4"}`,
  );
  const absPalette = options.palettePath
    ? resolve(options.palettePath)
    : `${absOutput}.palette.png`;

  const candidateInput = options.inputVideoPath ?? project.source.videoPath;
  const inputExists = Boolean(candidateInput && existsSync(candidateInput));
  const useSyntheticInput =
    options.useSyntheticInput ?? (!inputExists && Boolean(project.source.syntheticDemo));

  let hasAudio = options.hasAudio;
  if (hasAudio === undefined && inputExists && candidateInput && !useSyntheticInput) {
    const probed = await probeMedia(candidateInput, ffprobeBin);
    hasAudio = Boolean(probed?.hasAudio);
  }

  const plan = buildFfmpegRenderPlan(project, {
    ...options,
    preset,
    outputPath: absOutput,
    palettePath: absPalette,
    inputVideoPath: candidateInput ? resolve(candidateInput) : undefined,
    useSyntheticInput,
    hasAudio: Boolean(hasAudio),
  });

  if (options.dryRun) {
    return {
      plan,
      outputPath: absOutput,
      bytesWritten: 0,
      elapsedMs: Date.now() - startedAt,
      dryRun: true,
    };
  }

  if (!useSyntheticInput && (!candidateInput || !existsSync(candidateInput))) {
    throw new Error(
      `Source video file not found: '${candidateInput ?? "(none)"}'. Provide --input <video.mp4> or enable useSyntheticInput.`,
    );
  }

  mkdirSync(dirname(absOutput), { recursive: true });

  try {
    for (let i = 0; i < plan.passes.length; i++) {
      const pass = plan.passes[i]!;
      await runFfmpegPassWithProgress(
        ffmpegBin,
        pass.args,
        plan.durationMs,
        i,
        plan.passes.length,
        pass.name,
        options.onProgress,
      );
    }
  } finally {
    if (preset === "gif" && existsSync(absPalette)) {
      try {
        rmSync(absPalette, { force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  const stat = statSync(absOutput);
  const probedOutput = await probeMedia(absOutput, ffprobeBin);

  return {
    plan,
    outputPath: absOutput,
    bytesWritten: stat.size,
    elapsedMs: Date.now() - startedAt,
    dryRun: false,
    probedOutput,
  };
}
