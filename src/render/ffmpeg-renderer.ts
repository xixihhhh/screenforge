/**
 * Real Local FFmpeg 4K 60fps MP4, WebM & 2-Pass Palette GIF Renderer.
 *
 * Executes compiled plans from `ffmpeg-plan.ts` via child_process `spawn("ffmpeg")`,
 * probes media inputs via `ffprobe`, streams composited frames with bounded backpressure,
 * and cleans up temporary palette artifacts cleanly.
 */
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { verifyAsset } from "./asset-integrity.js";
import type { StageInputs } from "./frame-compositor.js";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync, renameSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { type MediaAsset, type MediaProbeInfo, type RenderPreset, type ScreenForgeProject } from "../types/project.js";
import {
  type CompiledFfmpegPlan,
  type FfmpegPlanOptions,
  type H264Encoder,
  type VideoEncoder,
  type AudioMastering,
  h264Settings,
  renderSettings,
  buildFfmpegRenderPlan,
} from "./ffmpeg-plan.js";

export interface FfmpegAvailability {
  available: boolean;
  version: string | null;
  binary: string;
}

export type { MediaProbeInfo } from "../types/project.js";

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
  /** Null for dry runs, which never make hardware claims. */
  encoder: VideoEncoder | null;
  encoderFallback?: "probe-failed" | "encode-failed";
  audioMastering: AudioMastering;
  outputPath: string;
  bytesWritten: number;
  elapsedMs: number;
  dryRun: boolean;
  probedOutput?: MediaProbeInfo | null;
}

function runCapture(
  binary: string,
  args: string[],
  timeout?: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], timeout, killSignal: "SIGKILL" });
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

/** An encoder listed by a build may lack a driver, device, session or
 * support for the requested dimensions. Require two real H.264 packets. */
export async function probeH264Encoder(
  ffmpegBin: string,
  { width, height, fps, preset }: Pick<CompiledFfmpegPlan, "width" | "height" | "fps" | "preset">,
): Promise<H264Encoder> {
  const list = await runCapture(ffmpegBin, ["-nostdin", "-hide_banner", "-encoders"], 5000);
  if (list.code !== 0) return "libx264";
  const available = new Set(list.stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/)[1]));
  for (const codec of ["h264_videotoolbox", "h264_nvenc", "h264_vaapi"] as const) {
    if (!available.has(codec)) continue;
    const settings = h264Settings(codec, preset === "4k");
    const result = await runCapture(ffmpegBin, [
      "-nostdin", "-hide_banner", "-loglevel", "error", ...settings.device,
      "-f", "lavfi", "-i", `color=black:s=${width}x${height}:r=${fps},format=rgba`,
      "-vf", settings.filter, "-frames:v", "2", "-an", ...settings.options, "-f", "framecrc", "pipe:1",
    ], 8000);
    const packets = result.stdout.split(/\r?\n/).filter(line => /^0,/.test(line) && Number(line.split(",")[4]) > 0);
    if (result.code === 0 && !result.stderr.trim() && packets.length === 2 &&
        result.stdout.includes("#codec_id 0: h264") && result.stdout.includes(`#dimensions 0: ${width}x${height}`)) {
      return codec;
    }
  }
  return "libx264";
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

// MediaRecorder WebM files frequently lack Duration and report a nominal
// 1000 Hz timebase. Inspect packet timestamps without buffering a long capture.
async function packetTiming(path: string, ffprobe: string, video: boolean) {
  const child = spawn(ffprobe, [
    "-v", "error", "-select_streams", video ? "v:0" : "a:0",
    "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", path,
  ], { stdio: ["ignore", "pipe", "ignore"] });
  const done = new Promise<number | null>((resolve) => child.on("close", resolve));
  child.on("error", () => {});
  let start = Infinity, end = 0, count = 0, tail = 0;
  for await (const line of createInterface({ input: child.stdout })) {
    const [pts, duration] = line.split(",").map(Number);
    if (pts === undefined || !Number.isFinite(pts)) continue;
    start = Math.min(start, pts);
    if (pts >= end) { end = pts; tail = duration || 0; }
    count++;
  }
  if (await done !== 0 || !count) return { durationSec: 0, fps: 0 };
  const span = end - start;
  const durationSec = span + (tail || (count > 1 ? span / (count - 1) : 0));
  return { durationSec, fps: video && durationSec ? count / durationSec : 0 };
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
        codec_name?: string;
        channels?: number;
        sample_rate?: string;
        side_data_list?: Array<{ rotation?: number }>;
        disposition?: { attached_pic?: number };
        duration?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
      }>;
      format?: { duration?: string; format_name?: string };
    };
    const streams = parsed.streams ?? [];
    const vStream = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
    const aStream = streams.find((s) => s.codec_type === "audio");

    const rate = (raw?: string) => {
      const [num, den = 1] = (raw ?? "").split("/").map(Number);
      return num && den && num > 0 && den > 0 ? num / den : 0;
    };
    let fps = rate(vStream?.avg_frame_rate) || rate(vStream?.r_frame_rate);
    let durationSec = Number(vStream?.duration) || Number(parsed.format?.duration) || Number(aStream?.duration) || 0;
    if (!durationSec || (vStream && (!fps || fps >= 1000))) {
      const measured = await packetTiming(mediaPath, ffprobeBin, Boolean(vStream));
      fps = measured.fps || fps;
      durationSec = durationSec || measured.durationSec;
    }
    const rotate = vStream?.side_data_list?.some((entry) => Math.abs(entry.rotation ?? 0) % 180 === 90);
    return {
      hasVideo: Boolean(vStream),
      hasAudio: Boolean(aStream),
      width: Number((rotate ? vStream?.height : vStream?.width) ?? 0),
      height: Number((rotate ? vStream?.width : vStream?.height) ?? 0),
      durationSec,
      fps,
      formatName: parsed.format?.format_name ?? "",
      videoCodec: vStream?.codec_name,
      audioTracks: streams.filter((s) => s.codec_type === "audio").map((s) => ({
        codec: s.codec_name ?? "unknown",
        channels: s.channels ?? 0,
        sampleRate: Number(s.sample_rate ?? 0),
      })),
    };
  } catch {
    return null;
  }
}

/**
 * Generates a real synthetic MP4 test video via local FFmpeg (`testsrc2` + optional sine tone),
 * used by tests. The production renderer cannot fall back to this input.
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

async function encodePass(
  ffmpegBin: string,
  project: ScreenForgeProject,
  plan: CompiledFfmpegPlan,
  inputs: StageInputs,
  passIndex: number,
  temporaryOutput: string,
  onProgress?: (event: RenderProgressEvent) => void,
): Promise<void> {
  const { composeFrames } = await import("./frame-compositor.js");
  const pass = plan.passes[passIndex]!;
  const args = pass.args.map((arg) => arg === plan.outputPath ? temporaryOutput : arg);
  const child = spawn(ffmpegBin, [
    "-hide_banner", "-loglevel", "error", "-filter_complex_threads", "2", ...args,
  ], { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  let writeError: Error | null = null;
  child.stderr.on("data", (data) => { stderr = (stderr + data).slice(-1500); });
  child.stdin.on("error", (err) => { writeError = err; });
  child.on("error", (err) => { stderr = err.message; });
  const done = new Promise<number | null>((resolve) => child.on("close", resolve));
  let frame = 0;
  let lastPct = -1;
  const progress = (fraction: number) => {
    const pct = Math.floor((passIndex + fraction) * 100 / plan.passes.length);
    if (lastPct === pct) return;
    lastPct = pct;
    onProgress?.({
      passIndex, passCount: plan.passes.length, passName: pass.name,
      progress: pct, outTimeMs: Math.round(frame * 1000 / plan.fps), frame,
    });
  };
  try {
    for await (const pixels of composeFrames(ffmpegBin, project, plan, inputs)) {
      if (writeError) throw writeError;
      await new Promise<void>((resolve, reject) => {
        child.stdin.write(pixels, (err) => err ? reject(err) : resolve());
      });
      frame++;
      progress(Math.min(0.99, frame / plan.frameCount));
    }
    child.stdin.end();
    const code = await done;
    if (code !== 0) throw new Error(`FFmpeg exited with code ${code}`);
    progress(1);
  } catch (err) {
    child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
    throw new Error(`Render pass '${pass.name}': ${(err as Error).message} ${stderr}`.trim());
  }
}

/**
 * Compiles and executes a real local FFmpeg render (`1080p`, `4k`, `webm`, or 2-pass `gif`).
 */
export async function renderProjectWithFfmpeg(
  project: ScreenForgeProject,
  options: RenderExecutionOptions = {},
): Promise<RenderExecutionResult> {
  const startedAt = Date.now();
  const { encoder } = renderSettings(options.encoder, options.audioMastering);
  const ffmpegBin = options.ffmpegBin ?? "ffmpeg";
  const ffprobeBin = options.ffprobeBin ?? "ffprobe";
  const preset: RenderPreset = options.preset ?? "1080p";
  const absOutput = resolve(
    options.outputPath ?? `${project.id}-${preset}.${preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4"}`,
  );
  const absPalette = options.palettePath
    ? resolve(options.palettePath)
    : `${absOutput}.${randomUUID()}.palette.png`;

  const candidateInput = options.inputVideoPath ?? project.source.videoPath;
  const useSyntheticInput = options.useSyntheticInput ??
    (!candidateInput && !project.source.assetId && project.source.syntheticDemo === true);
  const inputs: StageInputs = {};
  let hasAudio = options.hasAudio;
  const audioPath = options.inputAudioPath ?? project.audio.sourcePath ?? project.source.audioPath;
  const checked: MediaAsset[] = [];
  if (!options.dryRun) {
    // Check SDK, CLI and MCP entry points as well as the HTTP preflight.
    // An explicitly selected replacement can be supplied with --input.
    const paths = {
      video: useSyntheticInput ? undefined : candidateInput,
      webcam: project.webcam.enabled ? project.source.webcamPath : undefined,
      audio: preset !== "gif" && options.hasAudio !== false ? audioPath : undefined,
    };
    for (const kind of ["video", "webcam", "audio"] as const) {
      const path = paths[kind];
      const asset = project.source.assets?.[kind];
      if (!asset || !path) continue;
      if (kind === "video" && options.inputVideoPath && !project.redactionMasks?.length &&
          resolve(path) !== resolve(asset.path) && resolve(path) !== resolve(project.source.videoPath ?? "")) continue;
      const binding = { ...asset, path };
      checked.push(binding);
      if (!await verifyAsset(binding, true)) {
        throw new Error(`Missing or changed ${kind}. Relink the original file before exporting.`);
      }
    }
    const videoInput = async (path: string | undefined, role: string) => {
      const media = path && await probeMedia(path, ffprobeBin);
      if (!media || !media.hasVideo || !media.width || !media.height) {
        throw new Error(`${role} missing or unreadable. Relink the media in Studio or supply --input. ${path ?? ""}`.trim());
      }
      if (resolve(path!) === absOutput) throw new Error("Choose an output file different from the source.");
      return { ...media, path: resolve(path!) };
    };
    if (!useSyntheticInput) {
      const video = await videoInput(candidateInput, "Source video");
      inputs.video = video;
      hasAudio ??= video.hasAudio;
    }
    if (project.webcam.enabled && (project.source.webcamPath || project.source.webcamAssetId)) {
      inputs.webcam = await videoInput(project.source.webcamPath, "Webcam video");
    }
    if (audioPath && preset !== "gif" && options.hasAudio !== false) {
      const audio = await probeMedia(audioPath, ffprobeBin);
      if (!audio?.hasAudio) throw new Error("Audio missing or unreadable. Relink the audio in Studio.");
      if (resolve(audioPath) === absOutput) throw new Error("Choose an output file different from the audio source.");
      hasAudio = true;
    }
  }

  const planOptions: FfmpegPlanOptions = {
    ...options,
    preset,
    outputPath: absOutput,
    palettePath: absPalette,
    inputVideoPath: candidateInput ? resolve(candidateInput) : undefined,
    useSyntheticInput,
    inputAudioPath: audioPath ? resolve(audioPath) : undefined,
    hasAudio: Boolean(hasAudio ?? (audioPath || project.source.assets?.video?.probe.hasAudio)),
  };
  const softwarePlan = buildFfmpegRenderPlan(project, planOptions);
  let plan = softwarePlan;

  if (options.dryRun) {
    return {
      plan,
      outputPath: absOutput,
      encoder: null,
      audioMastering: "off",
      bytesWritten: 0,
      elapsedMs: Date.now() - startedAt,
      dryRun: true,
    };
  }

  let encoderFallback: RenderExecutionResult["encoderFallback"];
  if (encoder !== "software" && softwarePlan.videoEncoder === "libx264") {
    const codec = await probeH264Encoder(ffmpegBin, softwarePlan);
    if (codec === "libx264") encoderFallback = "probe-failed";
    else plan = buildFfmpegRenderPlan(project, planOptions, codec);
  }
  mkdirSync(dirname(absOutput), { recursive: true });
  const temp = `${absOutput}.${randomUUID()}${extname(absOutput)}`;
  const stageProject = useSyntheticInput
    ? { ...project, source: { ...project.source, syntheticDemo: true, videoPath: undefined } }
    : project;
  let probedOutput: MediaProbeInfo | null = null;
  const encode = async () => {
    for (let i = 0; i < plan.passes.length; i++) {
      await encodePass(ffmpegBin, stageProject, plan, inputs, i, temp, options.onProgress);
    }
    probedOutput = await probeMedia(temp, ffprobeBin);
    if (!probedOutput?.hasVideo || probedOutput.width !== plan.width || probedOutput.height !== plan.height ||
        (planOptions.hasAudio && preset !== "gif" && !probedOutput.hasAudio) ||
        ((preset === "1080p" || preset === "4k") && probedOutput.videoCodec !== "h264")) {
      throw new Error("The encoded file is incomplete. Check FFmpeg and the source tracks.");
    }
  };
  try {
    try {
      await encode();
    } catch (error) {
      if (plan === softwarePlan) throw error;
      // A hardware session may disappear mid-job. Discard all partial bytes
      // and replay from the original masked source through the software plan.
      rmSync(temp, { force: true });
      encoderFallback = "encode-failed";
      plan = softwarePlan;
      await encode();
    }
    // Avoid publishing a completed artifact if a source changed mid-render.
    for (const asset of checked) {
      if (!await verifyAsset(asset)) throw new Error("Media changed during rendering. Relink it and retry.");
    }
    renameSync(temp, absOutput);
  } finally {
    rmSync(temp, { force: true });
    if (preset === "gif") rmSync(absPalette, { force: true });
  }

  const stat = statSync(absOutput);

  return {
    plan,
    outputPath: absOutput,
    encoder: plan.videoEncoder,
    encoderFallback,
    audioMastering: plan.audioMastering,
    bytesWritten: stat.size,
    elapsedMs: Date.now() - startedAt,
    dryRun: false,
    probedOutput,
  };
}
