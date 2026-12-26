import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEMO_PROJECT_ID,
  encodeWavBuffer,
  startStudioServer,
  synthesizeDemoSpeechPcm,
  type StudioServerHandle,
} from "../../src/index.js";

describe("Studio HTTP + SSE Server (`screenforge studio`)", () => {
  let workDir: string;
  let studio: StudioServerHandle;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "screenforge-server-test-"));
    const staticDir = join(workDir, "docs");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><html><body>ScreenForge UI</body></html>");

    studio = await startStudioServer({
      port: 0,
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
    expect(data.version).toBe("0.1.0");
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
});
