import { createHash } from "node:crypto";
import { readFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEMO_PROJECT_ID,
  ProjectStore,
  renderProjectWithFfmpeg,
  type MediaAsset,
  type ScreenForgeProject,
  encodeWavBuffer,
  startStudioServer,
  synthesizeDemoSpeechPcm,
  type StudioServerHandle,
} from "../../src/index.js";

import { audioStats, ffmpeg, measuredFrames, redBlueClip } from "../media-fixtures.js";

describe("Studio HTTP + SSE Server (`screenforge studio`)", () => {
  let workDir: string;
  let studio: StudioServerHandle;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "screenforge-server-test-"));
    const staticDir = join(workDir, "docs");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><body>ScreenForge UI</body></html>");

    studio = await startStudioServer({
      port: Number(process.env.SCREENFORGE_TEST_PORT ?? 0),
      host: "127.0.0.1",
      dbPath: join(workDir, "studio.sqlite"),
      staticDir,
      renderOutputDir: join(workDir, "renders"),
    });
  });

  afterAll(async () => {
    await studio.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("serves GET /api/health with version and FFmpeg status", async () => {
    const res = await fetch(`${studio.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data.name).toBe("screenforge");
    expect(data.version).toBe("0.6.0");
    expect(data.mode).toBe("local-studio");
    expect(data.ffmpegAvailable).toBe(true);
    expect(data.projectCount).toBeGreaterThanOrEqual(1);
  });

  it("supports full REST CRUD on /api/projects backed by SQLite", async () => {
    const listRes = await fetch(`${studio.baseUrl}/api/projects`);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as { projects: Array<{ id: string }> };
    expect(listData.projects.some((p) => p.id === DEMO_PROJECT_ID)).toBe(true);

    // Create cloned demo
    const createRes = await fetch(`${studio.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ template: "demo", id: "api-proj-1", name: "API Test Demo" }),
    });
    expect(createRes.status).toBe(201);

    // Update name
    const putRes = await fetch(`${studio.baseUrl}/api/projects/api-proj-1`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "API Test Demo Updated" }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { project: { name: string } };
    expect(putJson.project.name).toBe("API Test Demo Updated");

    // Fetch single
    const getRes = await fetch(`${studio.baseUrl}/api/projects/api-proj-1`);
    expect(getRes.status).toBe(200);

    // Delete
    const delRes = await fetch(`${studio.baseUrl}/api/projects/api-proj-1`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    const missingRes = await fetch(`${studio.baseUrl}/api/projects/api-proj-1`);
    expect(missingRes.status).toBe(404);
  });

  it("runs POST /api/projects/:id/auto-zoom and updates persisted zoom clips", async () => {
    const res = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/auto-zoom`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minScale: 1.9, maxScale: 2.6, springPreset: "cinematic" }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      zoomClips: Array<{ scale: number; springPreset: string }>;
      keystrokes: unknown[];
    };
    expect(data.zoomClips.length).toBeGreaterThanOrEqual(3);
    expect(data.zoomClips[0]!.scale).toBeGreaterThanOrEqual(1.9);
    expect(data.keystrokes.length).toBeGreaterThanOrEqual(3);
  });

  it("toggles silence cuts via POST /api/projects/:id/silence-cut and returns time saved", async () => {
    const onRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/silence-cut`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(onRes.status).toBe(200);
    const onData = (await onRes.json()) as { savedMs: number; videoSegments: unknown[] };
    expect(onData.savedMs).toBeGreaterThan(2000);
    expect(onData.videoSegments.length).toBe(3);

    const offRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/silence-cut`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    expect(offRes.status).toBe(200);
    const offData = (await offRes.json()) as { savedMs: number; videoSegments: unknown[] };
    expect(offData.savedMs).toBe(0);
    expect(offData.videoSegments.length).toBe(1);
  });

  it("accepts base64 WAV audio upload in POST /api/projects/:id/silence-cut", async () => {
    const pcm = synthesizeDemoSpeechPcm(16000, 16000);
    const wavB64 = Buffer.from(encodeWavBuffer(pcm, 16000)).toString("base64");
    const res = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/silence-cut`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wavBase64: wavB64, enabled: true }),
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { silenceRegions: unknown[]; savedMs: number };
    expect(data.silenceRegions.length).toBe(2);
    expect(data.savedMs).toBeGreaterThan(2000);
  });

  it("exports FCPXML v1.10, shot-manifest v1.0, and SRT/VTT captions via HTTP endpoints", async () => {
    const fcpRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/export/fcpxml`);
    expect(fcpRes.status).toBe(200);
    expect(fcpRes.headers.get("content-type")).toContain("application/xml");
    const xml = await fcpRes.text();
    expect(xml).toContain(`<fcpxml version="1.10">`);

    const manRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/export/shot-manifest`);
    expect(manRes.status).toBe(200);
    const man = (await manRes.json()) as { schema_version: string; source_tool: string };
    expect(man.schema_version).toBe("1.0");
    expect(man.source_tool).toBe("screenforge");

    const overlayRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/export/cutstudio-overlay`);
    expect(overlayRes.status).toBe(200);
    const overlay = (await overlayRes.json()) as { schema: string; targetTrack: { lane: string } };
    expect(overlay.schema).toBe("cutstudio.overlay.v1");
    expect(overlay.targetTrack.lane).toBe("V2");

    const vttRes = await fetch(`${studio.baseUrl}/api/projects/${DEMO_PROJECT_ID}/export/captions?format=vtt`);
    expect(vttRes.status).toBe(200);
    expect((await vttRes.text()).startsWith("WEBVTT")).toBe(true);
  });

  it("executes real local FFmpeg render job and streams SSE progress to completion", async () => {
    // Create a short 1.2s project for fast real SSE render verification
    await fetch(`${studio.baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "sse-short",
        name: "SSE Short Test",
        source: { width: 640, height: 360, fps: 12, durationMs: 1200, syntheticDemo: true },
        videoSegments: [{ id: "s1", startMs: 0, endMs: 1200, sourceInMs: 0, muted: false, speed: 1 }],
      }),
    });

    const startRes = await fetch(`${studio.baseUrl}/api/projects/sse-short/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset: "gif", fps: 10, useSyntheticInput: true }),
    });
    expect(startRes.status).toBe(202);
    const startData = (await startRes.json()) as { job: { id: string; outputPath: string } };
    expect(startData.job.id).toBeTruthy();

    // Consume live SSE stream until server closes on `done`
    const sseRes = await fetch(`${studio.baseUrl}/api/renders/${startData.job.id}/stream`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();

    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: done");
    expect(existsSync(startData.job.outputPath)).toBe(true);

    // Download rendered artifact over HTTP
    const dlRes = await fetch(`${studio.baseUrl}/api/renders/${startData.job.id}/download`);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe("image/gif");
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(dlBuf.subarray(0, 6).toString("ascii")).toBe("GIF89a");
  });

  it("serves static docs/ UI safely and prevents path traversal", async () => {
    const htmlRes = await fetch(`${studio.baseUrl}/`);
    expect(htmlRes.status).toBe(200);
    expect(await htmlRes.text()).toContain("ScreenForge UI");

    const traversalRes = await fetch(`${studio.baseUrl}/..%2Fpackage.json`);
    expect(traversalRes.status).toBe(404);
  });

  it("persists real MP4/WebM/audio, serves bounded ranges, reports missing assets and relinks by digest", async () => {
    const base = `${studio.baseUrl}/api/projects/asset-case`;
    const original = readFileSync(redBlueClip(workDir));
    const hash = createHash("sha256").update(original).digest("hex");
    const upload = (kind: string, bytes: Buffer, type: string) => fetch(`${base}/media?kind=${kind}`, {
      method: "POST", headers: { "Content-Type": type }, body: new Uint8Array(bytes),
    });
    await fetch(base, { method: "PUT", body: JSON.stringify({ name: "Saved recording" }) });
    const res = await upload("video", original, "video/mp4");
    expect(res.status).toBe(201);
    const { asset, project } = await res.json() as { asset: MediaAsset; project: ScreenForgeProject };
    expect(asset.assetId).toBe(hash);
    expect(asset.sha256).toBe(hash);
    expect(asset.path).toBe(join(workDir, "assets", hash + ".mp4"));
    expect(readFileSync(asset.path).equals(original)).toBe(true);
    expect(asset.probe).toMatchObject({ fps: 30, width: 640, height: 360, hasAudio: true, hasVideo: true });
    expect(asset.probe.audioTracks[0]?.sampleRate).toBe(48000);
    expect(project.source).toMatchObject({ assetId: hash, videoPath: asset.path, syntheticDemo: false, durationMs: 4000 });
    expect(project.videoSegments[0]!.endMs).toBe(4000);
    const range = await fetch(base + "/media", { headers: { Range: "bytes=73-106" } });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer()).equals(original.subarray(73, 107))).toBe(true);
    expect((await fetch(base + "/media", { headers: { Range: "bytes=9999999-" } })).status).toBe(416);

    const camera = join(workDir, "camera.webm");
    ffmpeg("-f", "lavfi", "-i", "color=lime:s=240x160:r=24:d=1", "-c:v", "libvpx-vp9", camera);
    expect((await upload("webcam", readFileSync(camera), "video/webm")).status).toBe(201);
    const wave = join(workDir, "replacement.wav");
    ffmpeg("-f", "lavfi", "-i", "sine=f=880:r=44100:d=4", wave);
    expect((await upload("audio", readFileSync(wave), "audio/wav")).status).toBe(201);
    const reopened = await ProjectStore.open({ dbPath: join(workDir, "studio.sqlite") });
    try {
      const saved = reopened.getProject("asset-case")!;
      expect(saved.source.assetId).toBe(hash);
      expect(saved.source.assets?.webcam?.probe).toMatchObject({ width: 240, height: 160, fps: 24 });
      expect(saved.source.assets?.audio?.probe.audioTracks[0]?.sampleRate).toBe(44100);
      expect(saved.audio.sourcePath).toBe(saved.source.audioPath);
    } finally { reopened.close(); }
    expect((await upload("video", Buffer.from("not a recording"), "video/mp4")).status).toBe(400);
    expect(readdirSync(join(workDir, "assets")).filter((name) => name.endsWith(".upload"))).toEqual([]);

    // Replace the file in place without changing its byte length. Size
    // checks alone must never authorize stale ETags, byte ranges or exports.
    const otherPath = join(workDir, "other.mp4");
    ffmpeg("-f", "lavfi", "-i", "color=yellow:s=640x360:r=30:d=4",
      "-f", "lavfi", "-i", "sine=f=880:r=48000:d=4", "-c:v", "libx264", "-c:a", "aac", "-b:a", "40k", otherPath);
    const other = readFileSync(otherPath);
    expect(other.byteLength + 8).toBeLessThan(original.byteLength);
    const changed = Buffer.alloc(original.byteLength);
    other.copy(changed);
    changed.writeUInt32BE(changed.length - other.length, other.length);
    changed.write("free", other.length + 4, "ascii");
    writeFileSync(asset.path, changed);
    expect(audioStats(asset.path).hz).toBeCloseTo(880, -1);
    expect(measuredFrames(asset.path)[3]![1]).toBeGreaterThan(190);
    const changedRange = await fetch(base + "/media?assetId=" + hash, { headers: { Range: "bytes=0-99" } });
    expect(changedRange.status).toBe(404);
    expect(changedRange.headers.has("etag")).toBe(false);
    expect((await fetch(base + "/media?assetId=" + hash)).status).toBe(404);
    expect((await fetch(base + "/media", { method: "HEAD" })).status).toBe(404);
    const rejected = await fetch(base + "/render", { method: "POST", body: "{}" });
    expect(rejected.status).toBe(422);
    expect(await rejected.text()).toMatch(/relink/i);
    await expect(renderProjectWithFfmpeg(project, { outputPath: join(workDir, "changed.mp4") })).rejects.toThrow(/relink/i);
    expect(existsSync(join(workDir, "changed.mp4"))).toBe(false);
    rmSync(asset.path);
    const state = await (await fetch(base)).json() as { missingMedia: string[] };
    expect(state.missingMedia).toContain("video");
    expect((await fetch(base + "/media")).status).toBe(404);
    const blocked = await fetch(base + "/render", { method: "POST", body: "{}" });
    expect(blocked.status).toBe(422);
    expect(await blocked.text()).toMatch(/relink/i);
    const relinked = await upload("video", original, "video/mp4");
    expect((await relinked.json() as { assetId: string }).assetId).toBe(hash);
    expect((await fetch(base + "/media", { method: "HEAD" })).status).toBe(200);
  });

  it("keeps silence snapshots through SQLite and the HTTP toggle", async () => {
    const base = `${studio.baseUrl}/api/projects/source-cuts`;
    const segments = [{id:"cut",startMs:0,endMs:1500,sourceInMs:2000,speed:2,muted:true}];
    await fetch(base, {method:"PUT",body:JSON.stringify({
      videoSegments:segments, audio:{silenceRegions:[{id:"s",startMs:2800,endMs:3600,enabled:true}]},
    })});
    const toggle = async (enabled: boolean) => (await fetch(base + "/silence-cut", {
      method: "POST", body: JSON.stringify({ enabled }),
    })).json() as Promise<{videoSegments: ScreenForgeProject["videoSegments"]; savedMs: number}>;
    const on = await toggle(true);
    expect(on.savedMs).toBe(400);
    expect(on.videoSegments.map((s) => [s.sourceInMs,s.speed,s.muted])).toEqual([[2000,2,true],[3600,2,true]]);
    expect((await toggle(false)).videoSegments).toEqual(segments);
  });
});
