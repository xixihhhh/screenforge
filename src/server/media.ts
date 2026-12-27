/** Project media stays beside projects.sqlite, outside the public Studio root. */
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { openVerifiedAsset, verifyAsset } from "../render/asset-integrity.js";
import { probeMedia } from "../render/ffmpeg-renderer.js";
import type { MediaAsset, MediaKind, MediaProbeInfo, ScreenForgeProject } from "../types/project.js";

const types: Record<string, string> = {
  ".mp4": "video/mp4", ".webm": "video/webm", ".wav": "audio/wav", ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".flac": "audio/flac", ".aac": "audio/aac",
};

function extension(probe: MediaProbeInfo): string {
  const formats = probe.formatName.split(",");
  if (formats.includes("webm")) return ".webm";
  if (formats.includes("mp4")) return probe.hasVideo ? ".mp4" : ".m4a";
  for (const name of ["wav", "mp3", "flac", "ogg", "aac"]) {
    if (formats.includes(name)) return "." + name;
  }
  throw new Error("Use MP4, WebM, WAV, M4A, MP3, AAC, Ogg or FLAC media.");
}

export function mediaKind(raw: string | null, contentType?: string): MediaKind {
  if (raw === "audio" || raw === "webcam" || raw === "video") return raw;
  if (raw === "screen") return "video";
  if (raw) throw new Error("Choose video, webcam or audio.");
  return contentType?.startsWith("audio/") ? "audio" : "video";
}

export async function registerMedia(req: IncomingMessage, dir: string, kind: MediaKind): Promise<MediaAsset> {
  await mkdir(dir, { recursive: true });
  const temp = join(dir, `.${randomUUID()}.upload`);
  const hash = createHash("sha256");
  let sizeBytes = 0;
  try {
    // Do not buffer the recording in memory or send it through the JSON body parser.
    await pipeline(req, new Transform({
      transform(chunk: Buffer, _encoding, next) {
        sizeBytes += chunk.byteLength;
        hash.update(chunk);
        next(null, chunk);
      },
    }), createWriteStream(temp, { flags: "wx", mode: 0o600 }));
    const probe = sizeBytes && await probeMedia(temp);
    if (!probe || !(probe.durationSec > 0) || !Number.isFinite(probe.durationSec)) {
      throw new Error("Cannot read this recording. Check the file and that ffprobe is installed.");
    }
    if (kind === "audio" ? !probe.hasAudio : !probe.hasVideo || !probe.width || !probe.height || !probe.fps) {
      throw new Error(`This file has no readable ${kind === "audio" ? "audio" : "video"} track.`);
    }
    const sha256 = hash.digest("hex");
    const ext = extension(probe);
    const path = join(dir, sha256 + ext);
    await rename(temp, path);
    return {
      assetId: sha256, sha256, path, sizeBytes, probe,
      mimeType: !probe.hasVideo && ext === ".webm" ? "audio/webm" : types[ext]!,
    };
  } finally {
    await rm(temp, { force: true });
  }
}

export function bindMedia(project: ScreenForgeProject, kind: MediaKind, asset: MediaAsset): ScreenForgeProject {
  const source = { ...project.source, assets: { ...project.source.assets, [kind]: asset } };
  const next = { ...project, source, updatedAt: new Date().toISOString() };
  const { probe, assetId, path } = asset;
  if (kind === "video" && project.redactionMasks?.length && project.source.assetId && project.source.assetId !== assetId) {
    throw new Error("This video differs from the masked original. Import it as a new project and review the regions.");
  }
  if (kind === "webcam") {
    source.webcamAssetId = assetId;
    source.webcamPath = path;
    next.webcam = { ...next.webcam, enabled: true };
  } else if (kind === "audio") {
    source.audioAssetId = assetId;
    source.audioPath = path;
    next.audio = { ...next.audio, sourcePath: path, sampleRate: probe.audioTracks[0]?.sampleRate || next.audio.sampleRate };
  } else {
    const durationMs = Math.max(1, Math.round(probe.durationSec * 1000));
    const { width, height, fps } = probe;
    const [clip] = project.videoSegments;
    // Resize only the untouched initial capture. Relinking an edit keeps
    // source trims, split points, rate changes, mute flags and the cut snapshot.
    if (clip && project.videoSegments.length === 1 && !project.audio.silenceCutEnabled &&
        clip.startMs === 0 && clip.sourceInMs === 0 && clip.speed === 1 && clip.endMs === source.durationMs) {
      next.videoSegments = [{ ...clip, endMs: durationMs }];
    }
    Object.assign(source, { assetId, videoPath: path, syntheticDemo: false, durationMs, width, height, fps });
    next.cursorTrack = { ...next.cursorTrack, durationMs, sourceWidth: width, sourceHeight: height };
    if (!source.audioAssetId && probe.audioTracks[0]?.sampleRate) {
      next.audio = { ...next.audio, sampleRate: probe.audioTracks[0].sampleRate };
    }
  }
  return next;
}

// Derive the path from a digest and a known extension. A JSON import can never
// turn this route into an arbitrary file server via a user-supplied videoPath.
export function boundAsset(project: ScreenForgeProject, dir: string, kind: MediaKind): MediaAsset | null {
  const asset = project.source.assets?.[kind];
  const id = kind === "video" ? project.source.assetId : kind === "audio" ? project.source.audioAssetId : project.source.webcamAssetId;
  if (!asset || !id || !/^[a-f0-9]{64}$/.test(id) || asset.assetId !== id || asset.sha256 !== id) return null;
  const ext = extname(asset.path);
  if (!(ext in types)) return null;
  const path = join(dir, id + ext);
  return { ...asset, path, mimeType: kind === "audio" && ext === ".webm" ? "audio/webm" : types[ext]! };
}

export async function missingBindings(project: ScreenForgeProject, dir: string, force = false): Promise<MediaKind[]> {
  const missing: MediaKind[] = [];
  const { source } = project;
  const required = {
    video: Boolean(source.assetId || !source.syntheticDemo || source.videoPath),
    webcam: Boolean(source.webcamAssetId || source.webcamPath),
    audio: Boolean(source.audioAssetId || source.audioPath || project.audio.sourcePath),
  };
  for (const kind of ["video", "webcam", "audio"] as const) {
    if (!required[kind]) continue;
    const asset = boundAsset(project, dir, kind);
    if (!asset || !await verifyAsset(asset, force)) missing.push(kind);
  }
  return missing;
}

export async function streamAsset(req: IncomingMessage, res: ServerResponse, asset: MediaAsset): Promise<boolean> {
  // Serve the descriptor we checked. Renaming a replacement over its path
  // between validation and streaming cannot silently change the response.
  const handle = await openVerifiedAsset(asset, !req.headers.range);
  if (!handle) return false;
  const { sizeBytes: size } = asset;
  const headers = {
    "Content-Type": asset.mimeType, "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-cache", ETag: `"${asset.sha256}"`,
  };
  let start = 0, end = size - 1;
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    }
    if (!match || (!match[1] && !match[2]) || start > end || start >= size) {
      await handle.close();
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return true;
    }
    res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  res.writeHead(req.headers.range ? 206 : 200, { ...headers, "Content-Length": end - start + 1 });
  if (req.method === "HEAD" || res.destroyed) { await handle.close(); res.end(); return true; }
  const file = handle.createReadStream({ start, end, autoClose: true });
  res.on("close", () => file.destroy());
  file.on("error", (err) => res.destroy(err));
  file.pipe(res);
  return true;
}
