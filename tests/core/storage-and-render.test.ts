import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ProjectStore,
  checkFfmpegAvailability,
  createDemoProject,
  generateSyntheticTestVideo,
  probeMedia,
  renderProjectWithFfmpeg,
} from "../../src/index.js";

describe("SQLite ProjectStore & Real Local FFmpeg Render Pipeline", () => {
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "screenforge-core-test-"));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("persists projects to `.screenforge/projects.sqlite` across close and reopen", async () => {
    const dbPath = join(workDir, ".screenforge", "projects.sqlite");
    const store1 = await ProjectStore.open({ dbPath });
    expect(existsSync(dbPath)).toBe(true);
    // Auto-seeds built-in demo project when empty
    expect(store1.countProjects()).toBe(1);

    const custom = createDemoProject({ id: "proj-custom", name: "Checkout Flow v2" });
    custom.stage.aspectRatio = "1:1";
    store1.saveProject(custom);
    expect(store1.countProjects()).toBe(2);
    store1.close();

    // Reopen fresh instance from disk
    const store2 = await ProjectStore.open({ dbPath, seedDemoIfEmpty: false });
    expect(store2.countProjects()).toBe(2);
    const loaded = store2.getProject("proj-custom");
    expect(loaded?.name).toBe("Checkout Flow v2");
    expect(loaded?.stage.aspectRatio).toBe("1:1");
    expect(store2.deleteProject("proj-custom")).toBe(true);
    expect(store2.getProject("proj-custom")).toBeNull();
    store2.close();
  });

  it("persists and updates async render job records in SQLite", async () => {
    const store = await ProjectStore.open({ dbPath: ":memory:" });
    const now = new Date().toISOString();
    store.createRenderJob({
      id: "job-1",
      projectId: "demo-saas-walkthrough",
      preset: "4k",
      fps: 60,
      status: "queued",
      progress: 0,
      outputPath: "/tmp/out.mp4",
      error: null,
      filtergraph: "[0:v]null[vout]",
      cliCommand: "screenforge render demo.sforge.json -o out.mp4",
      createdAt: now,
      updatedAt: now,
    });

    store.updateRenderJob("job-1", { status: "running", progress: 48 });
    expect(store.getRenderJob("job-1")?.progress).toBe(48);

    store.updateRenderJob("job-1", { status: "completed", progress: 100 });
    const jobs = store.listRenderJobs("demo-saas-walkthrough");
    expect(jobs.length).toBe(1);
    expect(jobs[0]!.status).toBe("completed");
    store.close();
  });

  it("detects local FFmpeg installation", async () => {
    const info = await checkFfmpegAvailability();
    expect(info.available).toBe(true);
    expect(info.version).toBeTruthy();
  });

  it("renders a real MP4 via local FFmpeg with spring auto-zoom, stage framing & progress callbacks", async () => {
    const inputVideo = join(workDir, "src-clip.mp4");
    await generateSyntheticTestVideo(inputVideo, {
      width: 640,
      height: 360,
      fps: 24,
      durationSec: 2.0,
      withAudio: false,
    });

    const project = createDemoProject({ id: "short-mp4-test" });
    project.source.durationMs = 2000;
    project.source.width = 640;
    project.source.height = 360;
    project.source.fps = 24;
    project.source.videoPath = inputVideo;
    project.videoSegments = [{ id: "s1", startMs: 0, endMs: 2000, sourceInMs: 0, muted: false, speed: 1 }];
    project.zoomClips = [
      {
        id: "z1",
        startMs: 300,
        endMs: 1500,
        scale: 2.0,
        focusX: 0.72,
        focusY: 0.35,
        followCursor: false,
        springPreset: "snappy",
      },
    ];

    const outMp4 = join(workDir, "rendered-zoom.mp4");
    const progressValues: number[] = [];
    const res = await renderProjectWithFfmpeg(project, {
      preset: "1080p",
      fps: 24,
      inputVideoPath: inputVideo,
      outputPath: outMp4,
      onProgress: (ev) => progressValues.push(ev.progress),
    });

    expect(res.dryRun).toBe(false);
    expect(existsSync(outMp4)).toBe(true);
    expect(res.bytesWritten).toBeGreaterThan(2000);
    expect(res.probedOutput?.hasVideo).toBe(true);
    expect(res.probedOutput?.width).toBe(1920);
    expect(res.probedOutput?.height).toBe(1080);
    expect(progressValues.length).toBeGreaterThan(0);
    expect(progressValues[progressValues.length - 1]).toBe(100);
  });

  it("renders a real 2-pass Palette GIF via local FFmpeg and cleans up temporary palette", async () => {
    const project = createDemoProject({ id: "short-gif-test" });
    project.source.durationMs = 1200;
    project.source.fps = 12;
    project.videoSegments = [{ id: "s1", startMs: 0, endMs: 1200, sourceInMs: 0, muted: false, speed: 1 }];
    project.zoomClips = [
      {
        id: "z1",
        startMs: 200,
        endMs: 900,
        scale: 1.8,
        focusX: 0.4,
        focusY: 0.4,
        followCursor: false,
        springPreset: "smooth",
      },
    ];

    const outGif = join(workDir, "rendered.gif");
    const palettePath = `${outGif}.palette.png`;
    const res = await renderProjectWithFfmpeg(project, {
      preset: "gif",
      fps: 10,
      useSyntheticInput: true,
      outputPath: outGif,
      palettePath,
    });

    expect(existsSync(outGif)).toBe(true);
    expect(existsSync(palettePath)).toBe(false); // Cleaned up cleanly!
    expect(res.bytesWritten).toBeGreaterThan(1000);
    const header = readFileSync(outGif).subarray(0, 6).toString("ascii");
    expect(header).toBe("GIF89a");
  });

  it("renders multi-segment silence-cut MP4 preserving audio stream via local FFmpeg", async () => {
    const inputAv = join(workDir, "src-av.mp4");
    await generateSyntheticTestVideo(inputAv, {
      width: 640,
      height: 360,
      fps: 24,
      durationSec: 2.5,
      withAudio: true,
    });

    const project = createDemoProject({ id: "av-cut-test" });
    project.source.durationMs = 2500;
    project.source.fps = 24;
    project.source.videoPath = inputAv;
    // Cut out middle 0.7s dead air: keep [0..0.9s] and [1.6..2.4s] -> 1.7s edited
    project.videoSegments = [
      { id: "s1", startMs: 0, endMs: 900, sourceInMs: 0, muted: false, speed: 1 },
      { id: "s2", startMs: 900, endMs: 1700, sourceInMs: 1600, muted: false, speed: 1 },
    ];
    project.zoomClips = [];

    const outAv = join(workDir, "rendered-av-cut.mp4");
    const res = await renderProjectWithFfmpeg(project, {
      preset: "1080p",
      fps: 24,
      inputVideoPath: inputAv,
      outputPath: outAv,
    });

    expect(existsSync(outAv)).toBe(true);
    const probe = await probeMedia(outAv);
    expect(probe?.hasVideo).toBe(true);
    expect(probe?.hasAudio).toBe(true);
    expect(probe!.durationSec).toBeGreaterThan(1.3);
    expect(probe!.durationSec).toBeLessThan(2.2);
    expect(res.bytesWritten).toBeGreaterThan(2000);
  });

  it("supports dryRun returning compiled filtergraph without writing output file", async () => {
    const project = createDemoProject();
    const outDry = join(workDir, "never-written.mp4");
    const res = await renderProjectWithFfmpeg(project, {
      preset: "4k",
      fps: 60,
      outputPath: outDry,
      dryRun: true,
    });
    expect(res.dryRun).toBe(true);
    expect(res.bytesWritten).toBe(0);
    expect(existsSync(outDry)).toBe(false);
    expect(res.plan.width).toBe(3840);
  });
});
