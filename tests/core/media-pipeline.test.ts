import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildFfmpegRenderPlan, createDemoProject, evaluateCameraAt, normalizeProject, renderProjectWithFfmpeg,
  type ScreenForgeProject,
} from "../../src/index.js";
import { composeFrames } from "../../src/render/frame-compositor.js";
import { audioStats, ffmpeg, frameHashes, measuredFrames, redBlueClip } from "../media-fixtures.js";

describe("Decoded media regressions", () => {
  const dir = mkdtempSync(join(tmpdir(), "screenforge-frames-"));
  let base: ScreenForgeProject;

  beforeAll(() => {
    base = normalizeProject({
      id: "capture", name: "Capture",
      source: { videoPath: redBlueClip(dir), width: 640, height: 360, durationMs: 4000, fps: 30 },
    });
    base.stage.cursorVisible = false;
    base.webcam.enabled = false;
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("never substitutes synthetic content for a missing recording", async () => {
    const outputPath = join(dir, "missing.mp4");
    const p = createDemoProject();
    p.source.videoPath = join(dir, "removed.mp4");
    await expect(renderProjectWithFfmpeg(p, { outputPath })).rejects.toThrow(/relink/i);
    await expect(renderProjectWithFfmpeg(normalizeProject({}), { outputPath })).rejects.toThrow(/relink/i);
    expect(existsSync(outputPath)).toBe(false);
  });

  it("decodes real red/blue source frames and keeps a silent audio track for a single muted segment", async () => {
    for (const muted of [false, true]) {
      const project = structuredClone(base);
      project.videoSegments[0]!.muted = muted;
      const { outputPath } = await renderProjectWithFfmpeg(project, {
        fps: 12, outputPath: join(dir, muted ? "muted.mp4" : "audible.mp4"),
      });
      const frames = measuredFrames(outputPath);
      const audio = audioStats(outputPath);
      expect(frames.length).toBe(48);
      expect(frames[4]![0]).toBeGreaterThan(200);
      expect(frames.findIndex(([, , b]) => b! > 200)).toBe(24);
      expect(frames.at(-1)![2]).toBeGreaterThan(200);
      expect(audio.duration).toBeCloseTo(4, 1);
      if (muted) expect(audio.rms).toBeLessThan(-60);
      else {
        expect(audio.rms).toBeGreaterThan(-35);
        expect(audio.hz).toBeCloseTo(440, -1);
      }
      console.log("Decoded MP4", { muted, frames: frames.length, ...audio });
    }
  }, 120_000);

  it("measures the 0.8s zoom inside a 60s clip on the rendered pixel grid", async () => {
    const path = join(dir, "target.mp4");
    ffmpeg("-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=60",
      "-vf", "drawbox=x=140:y=40:w=40:h=100:color=white:t=fill", "-c:v", "libx264", path);
    const project = normalizeProject({
      source: { videoPath: path, width: 320, height: 180, durationMs: 60000, fps: 10 },
      zoomClips: [{ id: "short", startMs: 400, endMs: 1200, scale: 2.3,
        focusX: 0.5, focusY: 0.5, followCursor: false, springPreset: "smooth" }],
    });
    Object.assign(project.stage, { paddingPct: 0, cornerRadius: 0, shadowStrength: 0, windowFrame: "none", cursorVisible: false });
    project.webcam.enabled = false;
    const plan = buildFfmpegRenderPlan(project, { fps: 60, maxCameraKnots: 28 });
    expect(plan.hasZoomAnimation).toBe(true);
    expect(plan.frameCount).toBe(3600);
    expect(plan.physicsHz).toBe(120);
    // Use the production compositor at a reduced raster for all 600 frames.
    const small = { ...buildFfmpegRenderPlan(project, { fps: 10 }), width: 320, height: 180 };
    const widths: number[] = [];
    for await (const frame of composeFrames("ffmpeg", project, small, {
      video: { path, width: 320, height: 180, durationSec: 60 },
    })) {
      let pixels = 0;
      for (let x = 0; x < 320; x++) if (frame[(90 * 320 + x) * 4]! > 128) pixels++;
      widths.push(pixels);
    }
    const peak = Math.max(...widths) / widths[0]!;
    expect(widths).toHaveLength(600);
    expect(Math.abs(peak - 2.3)).toBeLessThan(0.05);
    expect(widths.at(-1)).toBe(widths[0]);
    for (let i = 0; i < 24; i++) {
      expect(Math.abs(widths[i]! / widths[0]! - evaluateCameraAt(project, i * 100).scale)).toBeLessThan(0.055);
    }
    console.log("Decoded zoom", { frames: widths.length, peak });
  }, 120_000);

  it.each(["1080p", "gif"] as const)("bakes real PiP, cursor, clicks, bezel, shadow, captions and HUD into %s", async (preset) => {
    const camera = join(dir, `camera-${preset}.mp4`);
    ffmpeg("-f", "lavfi", "-i", "color=lime:s=160x160:r=30:d=2", "-c:v", "libx264", camera);
    const off = structuredClone(base);
    off.videoSegments[0]!.endMs = 2000;
    Object.assign(off.stage, { cornerRadius: 0, shadowStrength: 0, windowFrame: "none", motionBlurStrength: 0 });
    const on = structuredClone(off);
    on.stage = { ...base.stage, cursorVisible: true, motionBlurStrength: 1 };
    on.cursorTrack.events = [
      { tMs: 0, kind: "move", x: 0.26, y: 0.3 },
      { tMs: 350, kind: "click", x: 0.5, y: 0.48, button: "left" },
    ];
    on.zoomClips = [{ id: "z", startMs: 400, endMs: 1200, scale: 2.3,
      focusX: 0.75, focusY: 0.35, followCursor: false, springPreset: "smooth" }];
    on.webcam.enabled = true;
    on.source.webcamPath = camera;
    on.keystrokes = [{ id: "key", startMs: 0, endMs: 900, keys: ["Enter"], label: "Enter", position: "bottom-center" }];
    on.audio.captions = [{ id: "caption", startMs: 200, endMs: 1900, text: "Real subtitle" }];
    const hashes: string[][] = [];
    for (const [label, p] of [["off", off], ["on", on]] as const) {
      const outputPath = join(dir, label + (preset === "gif" ? ".gif" : ".mp4"));
      await renderProjectWithFfmpeg(p, { outputPath, preset, fps: 30, hasAudio: false });
      hashes.push(frameHashes(outputPath));
      if (label === "on") {
        const pixel = ffmpeg("-i", outputPath, "-frames:v", "1", "-vf",
          "crop=8:8:iw*0.9:ih*0.82,scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "pipe:1");
        expect(pixel[1]).toBeGreaterThan(180);
      }
    }
    const changed = hashes[0]!.filter((md5, i) => md5 !== hashes[1]![i]).length;
    expect(hashes[0]).toHaveLength(60);
    expect(hashes[1]).toHaveLength(60);
    expect(changed).toBe(60);
    console.log("Decoded framemd5", { preset, changed });
  }, 120_000);

  it("isolates each layer against the same moving camera with decoded MP4 frame hashes", async () => {
    const input = join(dir, "texture.mp4");
    ffmpeg("-f", "lavfi", "-i", "testsrc2=s=640x360:r=12:d=1", "-c:v", "libx264", input);
    const on = structuredClone(base);
    on.source.videoPath = input;
    on.videoSegments[0]!.endMs = 250;
    on.stage.cursorVisible = true;
    on.stage.motionBlurStrength = 1;
    on.webcam.enabled = true;
    on.source.webcamPath = input;
    on.cursorTrack.events = [{ tMs: 0, kind: "click", x: 0.55, y: 0.48, button: "left" }];
    on.zoomClips = [{ id: "pan", startMs: 0, endMs: 400, scale: 2.3,
      focusX: 0.78, focusY: 0.5, followCursor: false, springPreset: "snappy" }];
    on.keystrokes = [{ id: "key", startMs: 0, endMs: 400, keys: ["A"], label: "A", position: "bottom-center" }];
    on.audio.captions = [{ id: "cap", startMs: 0, endMs: 400, text: "Visible" }];
    const render = async (p: ScreenForgeProject) => {
      const outputPath = join(dir, "isolate.mp4");
      await renderProjectWithFfmpeg(p, { outputPath, fps: 12, hasAudio: false });
      return frameHashes(outputPath);
    };
    const hashes = await render(on);
    const remove: Record<string, (p: ScreenForgeProject) => void> = {
      cursor: (p) => { p.stage.cursorVisible = false; },
      ripple: (p) => { p.stage.clickRippleColor = "transparent"; },
      radius: (p) => { p.stage.cornerRadius = 0; },
      shadow: (p) => { p.stage.shadowStrength = 0; },
      bezel: (p) => { p.stage.windowFrame = "none"; },
      webcam: (p) => { p.webcam.enabled = false; },
      keys: (p) => { p.keystrokes = []; },
      subtitles: (p) => { p.audio.captions = []; },
      blur: (p) => { p.stage.motionBlurStrength = 0; },
    };
    for (const [layer, disable] of Object.entries(remove)) {
      const off = structuredClone(on);
      disable(off);
      const changed = await render(off);
      expect(changed, layer).toHaveLength(3);
      expect(changed, layer).not.toEqual(hashes);
    }
  }, 120_000);
});
