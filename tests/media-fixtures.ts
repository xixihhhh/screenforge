import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** Short closed-form signals keep these checks independent of network assets. */
export function ffmpeg(...args: string[]) {
  return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args],
    { maxBuffer: 16 * 1024 * 1024 });
}

export function redBlueClip(dir: string) {
  const path = join(dir, "red-blue.mp4");
  ffmpeg("-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=2",
    "-f", "lavfi", "-i", "color=blue:s=640x360:r=30:d=2",
    "-f", "lavfi", "-i", "sine=f=440:r=48000:d=4",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path);
  return path;
}

export function measuredFrames(file: string) {
  const rgb = ffmpeg("-i", file, "-an", "-vf",
    "crop=64:64:iw/3:ih/2,scale=1:1:flags=area,format=rgb24",
    "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1");
  return Array.from({ length: rgb.length / 3 }, (_, i) => Array.from(rgb.subarray(i * 3, i * 3 + 3)));
}

export function audioStats(file: string) {
  const pcm = ffmpeg("-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1");
  let sum = 0, crossings = 0, last = 0;
  for (let i = 0; i < pcm.length; i += 4) {
    const sample = pcm.readFloatLE(i);
    if (sample >= 0 && last < 0) crossings++;
    sum += sample ** 2;
    last = sample;
  }
  const samples = pcm.length / 4;
  if (!samples) throw new Error("No decoded audio samples");
  return {
    rms: 10 * Math.log10(sum / samples),
    duration: samples / 48000,
    hz: crossings * 48000 / samples,
  };
}

export function frameHashes(file: string) {
  return ffmpeg("-i", file, "-an", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "framemd5", "pipe:1")
    .toString("utf8").split(/\r?\n/).filter((line) => /^\d/.test(line))
    .map((line) => line.split(",").at(-1)!.trim());
}
