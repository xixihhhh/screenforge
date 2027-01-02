/** Local stage export. Decode one bounded segment at a time and let the
 * encoder's writable stream apply backpressure to both video decoders. */
import { spawn } from "node:child_process";
import { createCanvas, ImageData, loadImage, type Canvas } from "@napi-rs/canvas";
import { iterateCameraFrames } from "../engine/spring-camera.js";
import {
  defaultKeystrokeHudConfig,
  normalizeWindowFrame,
  resolveSpotlightConfig,
  validateRedactionMasks,
  type RedactionMask,
  type ScreenForgeProject,
} from "../types/project.js";
import type { CompiledFfmpegPlan } from "./ffmpeg-plan.js";
import { renderStageFrame, sourceMaskBounds } from "./stage-renderer.js";

export interface DecodeSource {
  path: string;
  width: number;
  height: number;
  durationSec: number;
  fps?: number;
}

export interface StageInputs {
  video?: DecodeSource;
  webcam?: DecodeSource;
}

// A fractional seek can start on the next source frame. Resampling can then
// duplicate that frame or pull it earlier than the camera clock predicts.
// Apply timed masks to the original presentation timestamps before setpts,
// fps, scale or tpad. Missing timestamps default to masked.
function timedMasks(source: DecodeSource, project: ScreenForgeProject): string[] {
  validateRedactionMasks(project.redactionMasks);
  const timed = (project.redactionMasks ?? []).filter(m => m.startMs !== undefined || m.endMs !== undefined);
  if (!timed.length) return [];
  const guard = 1 / Math.max(1, source.fps || project.source.fps || 1);
  return ["format=rgba", ...timed.map((m: RedactionMask) => {
    const { x, y, width, height } = sourceMaskBounds(m, source.width, source.height);
    const first = Math.max(0, (m.startMs ?? 0) / 1000 - guard);
    const last = m.endMs === undefined ? "inf" : (m.endMs / 1000 + guard).toFixed(9);
    const color = (m.color ?? "#000000").slice(1);
    return `drawbox=x=${x}:y=${y}:w=${width}:h=${height}:color=0x${color}:t=fill:replace=1:enable='isnan(t)+between(t,${first.toFixed(9)},${last})'`;
  })];
}

async function* decodeClip(
  ffmpegBin: string,
  source: DecodeSource,
  sourceMs: number,
  speed: number,
  fps: number,
  frames: number,
  beforeRetiming: string[],
): AsyncGenerator<Canvas> {
  const { width, height } = source;
  const surface = createCanvas(width, height);
  const ctx = surface.getContext("2d");
  const pixels = new ImageData(width, height);
  const bytes = Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.byteLength);
  const child = spawn(ffmpegBin, [
    "-nostdin", "-hide_banner", "-loglevel", "error",
    ...(beforeRetiming.length ? ["-copyts", "-start_at_zero"] : []),
    "-ss", (sourceMs / 1000).toFixed(6), "-i", source.path, "-map", "0:v:0", "-an",
    "-vf", [...beforeRetiming, `setpts=(PTS-STARTPTS)/${speed}`, `fps=${fps}`, `scale=${width}:${height}`,
      "tpad=stop_mode=clone:stop_duration=1"].join(","),
    "-frames:v", String(frames), "-pix_fmt", "rgba", "-threads", "2", "-f", "rawvideo", "pipe:1",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let error = "";
  child.stderr.on("data", (chunk) => { error = (error + chunk).slice(-1500); });
  child.on("error", (err) => { error = err.message; });
  const done = new Promise<number | null>((resolve) => child.on("close", resolve));
  let offset = 0;
  let count = 0;
  try {
    for await (const data of child.stdout) {
      const chunk = data as Buffer;
      let cursor = 0;
      while (cursor < chunk.length) {
        const size = Math.min(bytes.length - offset, chunk.length - cursor);
        chunk.copy(bytes, offset, cursor, cursor + size);
        cursor += size;
        offset += size;
        if (offset === bytes.length) {
          ctx.putImageData(pixels, 0, 0);
          offset = 0;
          count++;
          yield surface;
        }
      }
    }
    const code = await done;
    if (code !== 0 || offset || count !== frames) {
      throw new Error(`Decoded ${count}/${frames} frames from ${source.path}. Check the media or relink it. ${error}`);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await done;
  }
}

/** An output frame belongs to the half-open timeline interval [start,end).
 * Use absolute frame boundaries, so fractional cuts never accumulate drift. */
async function* decodeTimeline(
  ffmpegBin: string,
  source: DecodeSource,
  project: ScreenForgeProject,
  fps: number,
  isWebcam = false,
): AsyncGenerator<Canvas | null> {
  const beforeRetiming = isWebcam ? [] : timedMasks(source, project);
  let cursor = 0;
  for (const seg of [...project.videoSegments].sort((a, b) => a.startMs - b.startMs)) {
    const first = Math.ceil(seg.startMs * fps / 1000);
    const end = Math.ceil(seg.endMs * fps / 1000);
    if (first < cursor) throw new Error("Video segments overlap. Trim the timeline before rendering.");
    while (cursor < first) { cursor++; yield null; }
    if (first === end) continue;
    const sourceMs = seg.sourceInMs + (first * 1000 / fps - seg.startMs) * seg.speed;
    let frames = end - first;
    if (isWebcam && source.durationSec > 0) {
      frames = Math.min(frames, Math.max(0, Math.ceil((source.durationSec - sourceMs / 1000) * fps / seg.speed)));
    }
    if (frames > 0) yield* decodeClip(ffmpegBin, source, sourceMs, seg.speed, fps, frames, beforeRetiming);
    cursor = first + frames;
    while (cursor < end) { cursor++; yield null; }
  }
}

export async function* composeFrames(
  ffmpegBin: string,
  project: ScreenForgeProject,
  plan: CompiledFfmpegPlan,
  inputs: StageInputs,
): AsyncGenerator<Buffer> {
  // Ensure studio presentation defaults (bezel, 3D tilt, spotlight vignette, keystroke HUD) are resolved cleanly.
  const spotlightCfg = resolveSpotlightConfig(project.stage);
  const preparedProject: ScreenForgeProject = {
    ...project,
    stage: {
      ...project.stage,
      windowFrame: normalizeWindowFrame(project.stage.windowFrame, "macos-window"),
      tilt3dEnabled: project.stage.tilt3dEnabled ?? true,
      tilt3dStrength: project.stage.tilt3dStrength ?? 0.45,
      spotlightEnabled: spotlightCfg.enabled,
      spotlightStrength: spotlightCfg.strength,
      spotlightRadius: spotlightCfg.radius,
      keystrokeHud: project.stage.keystrokeHud ?? defaultKeystrokeHudConfig(),
    },
  };
  const stage = createCanvas(plan.width, plan.height);
  // The browser and Skia expose the same Canvas 2D calls used by renderStageFrame.
  const ctx = stage.getContext("2d") as unknown as CanvasRenderingContext2D;
  const video = inputs.video && decodeTimeline(ffmpegBin, inputs.video, preparedProject, plan.fps);
  const webcam = inputs.webcam && decodeTimeline(ffmpegBin, inputs.webcam, preparedProject, plan.fps, true);
  const wallpaper = preparedProject.stage.customWallpaperUrl;
  let wallpaperImg: HTMLImageElement | undefined;
  if (preparedProject.stage.wallpaperPreset === "custom" && wallpaper) {
    if (!wallpaper.startsWith("data:image/")) throw new Error("Re-import the custom wallpaper before local rendering.");
    wallpaperImg = await loadImage(wallpaper) as unknown as HTMLImageElement;
  }
  let index = 0;
  try {
    for (const frame of iterateCameraFrames(preparedProject, plan.fps)) {
      if (index >= plan.frameCount) break;
      const main = await video?.next();
      const camera = await webcam?.next();
      if (main?.done || camera?.done) throw new Error("Media ended before the timeline. Check your trims.");
      renderStageFrame(ctx, preparedProject, frame, plan.width, plan.height, {
        videoEl: main?.value as unknown as HTMLCanvasElement | undefined,
        webcamEl: camera?.value as unknown as HTMLCanvasElement | undefined,
        wallpaperImg,
      });
      index++;
      // The encoder awaits each write before we reuse the backing surface.
      yield stage.data();
    }
    if (index !== plan.frameCount) throw new Error(`Composited ${index}/${plan.frameCount} frames.`);
    // Drain the last subprocess and propagate errors even after its last frame.
    await Promise.all([video?.next(), webcam?.next()]);
  } finally {
    await Promise.all([video?.return(undefined), webcam?.return(undefined)]);
  }
}
