import {
  MP4, WEBM, WAVE, FLAC, OGG, MP3, ADTS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, CanvasSource, CanvasSink, type WrappedCanvas,
  Input, Output, UrlSource, WebMOutputFormat,
} from "mediabunny";
import {
  type CameraTrackEvaluator, type ScreenForgeProject,
  getTimelineDurationMs, resolveOutputDimensions,
} from "../../../src/browser-engine.js";
import { renderStageFrame } from "../canvas/stage-renderer.js";

const formats = [MP4, WEBM, WAVE, FLAC, OGG, MP3, ADTS];

export async function readVideoInfo(file: Blob) {
  const input = new Input({ formats, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error("Choose a recording with a video track.");
    const [width, height, seconds, stats] = await Promise.all([
      track.getDisplayWidth(), track.getDisplayHeight(), track.computeDuration(), track.computePacketStats(180),
    ]);
    if (!width || !height || !Number.isFinite(seconds) || seconds <= 0) {
      throw new Error("Could not read the duration of this video.");
    }
    return { width, height, durationMs: Math.round(seconds * 1000),
      fps: Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0 ? stats.averagePacketRate : 30 };
  } finally {
    input.dispose();
  }
}

function waitFor(video: HTMLVideoElement, event: "loadeddata" | "seeked", start: () => void) {
  return new Promise<void>((resolve, reject) => {
    const fail = () => finish(new Error("Could not decode this recording. Relink it or try local export."));
    const done = () => finish();
    const timer = window.setTimeout(fail, 15_000);
    function finish(error?: Error) {
      window.clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener("error", fail);
      if (error) reject(error);
      else resolve();
    }
    video.addEventListener(event, done);
    video.addEventListener("error", fail);
    try { start(); } catch { fail(); }
  });
}

// Dedicated decoders keep the preview's playhead and React effects from
// changing the export clock while a frame is being decoded.
async function openDecoder(source: HTMLVideoElement) {
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  await waitFor(video, "loadeddata", () => { video.src = source.currentSrc || source.src; });
  return video;
}

async function seekFrame(video: HTMLVideoElement, sourceMs: number) {
  const time = Math.max(0, Math.min(sourceMs / 1000, video.duration - 0.0001));
  await waitFor(video, "seeked", () => { video.currentTime = time; });
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    await waitFor(video, "loadeddata", () => {});
  }
  // Resolve a decoded image, never a live element that may change under drawImage.
  return createImageBitmap(video);
}

const AUDIO_RATE = 48_000;

/** Mix bounded output-time blocks. Each source packet is cropped in source
 * time, then scheduled on the edited timeline at the segment playback rate. */
async function mixAudioBlock(
  project: ScreenForgeProject, sink: AudioBufferSink, channels: number, start: number, end: number,
): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(channels, Math.round((end - start) * AUDIO_RATE), AUDIO_RATE);
  const gain = ctx.createGain();
  gain.gain.value = project.audio.muted ? 0 : project.audio.volume;
  gain.connect(ctx.destination);
  for (const clip of project.videoSegments) {
    const from = Math.max(start, clip.startMs / 1000);
    const to = Math.min(end, clip.endMs / 1000);
    if (clip.muted || gain.gain.value === 0 || from >= to) continue;
    const sourceStart = clip.sourceInMs / 1000 + (from - clip.startMs / 1000) * clip.speed;
    const sourceEnd = sourceStart + (to - from) * clip.speed;
    for await (const { buffer, timestamp } of sink.buffers(Math.max(0, sourceStart - 0.1), sourceEnd)) {
      const a = Math.max(sourceStart, timestamp);
      const b = Math.min(sourceEnd, timestamp + buffer.duration);
      if (a >= b) continue;
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.playbackRate.value = clip.speed;
      node.connect(gain);
      node.start(from - start + (a - sourceStart) / clip.speed, a - timestamp);
      node.stop(from - start + (b - sourceStart) / clip.speed);
    }
  }
  return ctx.startRendering();
}

export async function renderBrowserWebM(
  project: ScreenForgeProject, evaluator: CameraTrackEvaluator,
  media: {
    videoEl: HTMLVideoElement | null;
    webcamEl: HTMLVideoElement | null;
    audioUrl: string | null;
    wallpaperImg: HTMLImageElement | null;
  },
  onProgress: (percent: number) => void,
  signal: AbortSignal,
): Promise<Blob> {
  if (typeof VideoEncoder === "undefined") throw new Error("This browser cannot encode WebM. Use Chrome or local FFmpeg.");
  if (!media.videoEl && (!project.source.syntheticDemo || project.source.videoPath || project.source.assetId)) {
    throw new Error("Relink the screen recording before exporting.");
  }
  if (project.webcam.enabled && (project.source.webcamAssetId || project.source.webcamPath) && !media.webcamEl) {
    throw new Error("Relink the webcam recording before exporting.");
  }
  if ((project.audio.sourcePath || project.source.audioAssetId || project.source.audioPath) && !media.audioUrl) {
    throw new Error("Relink the audio before exporting.");
  }
  const dim = resolveOutputDimensions(project.stage.aspectRatio, "1080p");
  const scale = Math.min(1, 1280 / Math.max(dim.width, dim.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(dim.width * scale / 2) * 2;
  canvas.height = Math.round(dim.height * scale / 2) * 2;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  const fps = 30;
  const duration = getTimelineDurationMs(project) / 1000;
  const total = Math.ceil(duration * fps);
  const output = new Output({ target: new BufferTarget(), format: new WebMOutputFormat() });
  const picture = new CanvasSource(canvas, { codec: "vp9", bitrate: 5_000_000, keyFrameInterval: 2 });
  output.addVideoTrack(picture, { frameRate: fps });
  let main: HTMLVideoElement | null = null;
  let camera: HTMLVideoElement | null = null;
  let input: Input | undefined;
  let timedInput: Input | undefined;
  let samples: AsyncGenerator<WrappedCanvas | null, void> | undefined;
  const openInput = async (url: string) => new Input({ formats, source: url.startsWith("blob:")
    ? new BlobSource(await (await fetch(url)).blob())
    : new UrlSource(new URL(url, location.href)) });
  try {
    if (media.videoEl) main = await openDecoder(media.videoEl);
    if (media.webcamEl && project.webcam.enabled) camera = await openDecoder(media.webcamEl);
    const audioUrl = media.audioUrl || main?.src;
    if (audioUrl) input = await openInput(audioUrl);
    if (main && project.redactionMasks?.some(m => m.startMs !== undefined || m.endMs !== undefined)) {
      // Seeking an HTML video returns a picture, but not the timestamp of
      // the selected sample. For timed masks keep the actual source interval
      // alongside the decoded pixels, including variable-rate recordings.
      timedInput = main.src === audioUrl ? input : await openInput(main.src);
      const videoTrack = await timedInput?.getPrimaryVideoTrack();
      if (!videoTrack) throw new Error("Cannot check frame timing for source masks. Use local FFmpeg export.");
      const first = await videoTrack.getFirstTimestamp();
      function* times() {
        for (let i = 0; i < total; i++) yield Math.max(first, evaluator.at(i * 1000 / fps).sourceMs / 1000);
      }
      samples = new CanvasSink(videoTrack, { poolSize: 2 }).canvasesAtTimestamps(times());
    }
    const track = await input?.getPrimaryAudioTrack();
    if (!track && (media.audioUrl || project.source.assets?.video?.probe.hasAudio)) {
      throw new Error("Could not read the audio. Try local FFmpeg export.");
    }
    const channels = track ? Math.min(2, await track.getNumberOfChannels()) : 1;
    const sink = track && new AudioBufferSink(track);
    const audio = track && new AudioBufferSource({ codec: "opus", bitrate: 128_000 });
    if (audio) output.addAudioTrack(audio);
    await output.start();
    for (let i = 0; i < total; i++) {
      signal.throwIfAborted();
      const time = i / fps;
      const frame = evaluator.at(time * 1000);
      if (i % fps === 0 && audio && sink) {
        await audio.add(await mixAudioBlock(project, sink, channels, time, Math.min(time + 1, duration)));
      }
      const decoded = samples && (await samples.next()).value;
      if (samples && !decoded) throw new Error("Cannot confirm a masked frame. Try local FFmpeg export.");
      const video = !samples && main ? await seekFrame(main, frame.sourceMs) : null;
      const sourceSample = decoded ? {
        startMs: decoded.timestamp * 1000, endMs: (decoded.timestamp + decoded.duration) * 1000,
      } : undefined;
      let webcam: ImageBitmap | null = null;
      try {
        if (camera && frame.sourceMs / 1000 < camera.duration) webcam = await seekFrame(camera, frame.sourceMs);
        renderStageFrame(ctx, project, frame, canvas.width, canvas.height,
          { videoEl: decoded ? decoded.canvas as HTMLCanvasElement : video, sourceSample,
            webcamEl: webcam, wallpaperImg: media.wallpaperImg });
        await picture.add(time, Math.min(1 / fps, duration - time));
      } finally {
        video?.close();
        webcam?.close();
      }
      onProgress(Math.min(99, Math.round((i + 1) / total * 100)));
    }
    await output.finalize();
    return new Blob([output.target.buffer!], { type: "video/webm" });
  } finally {
    if (output.state !== "finalized") await output.cancel().catch(() => {});
    await samples?.return();
    if (timedInput !== input) timedInput?.dispose();
    input?.dispose();
    for (const video of [main, camera]) {
      if (!video) continue;
      video.removeAttribute("src");
      video.load();
    }
  }
}
