/**
 * ScreenForge Local Studio HTTP + SSE Server (`screenforge studio --port 4190`).
 *
 * Pure `node:http` implementation (zero framework dependencies -> zero CVE surface):
 * - REST CRUD backed by SQLite (`ProjectStore`)
 * - Auto-Zoom & Silence-Cut processing endpoints
 * - Async local FFmpeg render queue with live Server-Sent Events (`/api/renders/:id/stream`)
 * - FCPXML v1.10, shot-manifest v1.0, and SRT/VTT caption download endpoints
 * - Static serving of built `docs/` UI with path-traversal protection
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type RenderPreset,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
  normalizeProject,
} from "../types/project.js";
import { type AutoZoomOptions, applyAutoZoomToProject, parseCursorTrack } from "../engine/auto-zoom.js";
import { createDemoProject } from "../engine/demo-project.js";
import {
  detectSilenceFromPeaks,
  detectSilenceFromWav,
} from "../engine/silence-cut.js";
import { toggleProjectSilenceCut } from "../engine/timeline.js";
import { exportSrt, exportVtt } from "../export/captions.js";
import { exportCutStudioOverlay } from "../export/cutstudio-overlay.js";
import { exportFcpxml } from "../export/fcpxml.js";
import { exportShotManifest } from "../export/shot-manifest.js";
import { buildFfmpegRenderPlan, renderSettings } from "../render/ffmpeg-plan.js";
import { checkFfmpegAvailability, renderProjectWithFfmpeg } from "../render/ffmpeg-renderer.js";
import { bindMedia, boundAsset, mediaKind, missingBindings, registerMedia, streamAsset } from "./media.js";
import { ProjectStore, type RenderJobRecord } from "../storage/project-store.js";

const MAX_BODY_BYTES = 20 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export interface StudioServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  staticDir?: string;
  renderOutputDir?: string;
  seedDemoIfEmpty?: boolean;
}

export interface StudioServerHandle {
  server: Server;
  store: ProjectStore;
  port: number;
  host: string;
  baseUrl: string;
  close(): Promise<void>;
}

interface SseClient {
  res: ServerResponse;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendText(
  res: ServerResponse,
  status: number,
  body: string,
  contentType: string,
  downloadFilename?: string,
): void {
  const headers: Record<string, string | number> = {
    "Content-Type": contentType,
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  };
  if (downloadFilename) {
    headers["Content-Disposition"] = `attachment; filename="${downloadFilename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`;
  }
  res.writeHead(status, headers);
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectPromise(new Error("Request body exceeds 20MB limit."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolvePromise({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8").trim();
        if (!text) {
          resolvePromise({});
          return;
        }
        const parsed = JSON.parse(text) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          rejectPromise(new Error("Request body must be a JSON object."));
          return;
        }
        resolvePromise(parsed as Record<string, unknown>);
      } catch (err) {
        rejectPromise(new Error(`Invalid JSON body: ${(err as Error).message}`));
      }
    });
    req.on("error", rejectPromise);
  });
}

function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
}

function defaultStaticDir(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const candidateFromDist = resolve(here, "../../docs");
  if (existsSync(candidateFromDist)) return candidateFromDist;
  return resolve(process.cwd(), "docs");
}

export async function createStudioServer(
  options: StudioServerOptions = {},
): Promise<{
  server: Server;
  store: ProjectStore;
  close(): Promise<void>;
}> {
  const store = await ProjectStore.open({
    dbPath: options.dbPath,
    seedDemoIfEmpty: options.seedDemoIfEmpty,
  });
  const assetsDir = store.path === ":memory:" ? resolve(".screenforge/assets") : join(dirname(store.path), "assets");
  const staticDir = resolve(options.staticDir ?? defaultStaticDir());
  const renderOutputDir = resolve(options.renderOutputDir ?? ".screenforge/renders");
  const ffmpegInfo = await checkFfmpegAvailability();

  const sseSubscribers = new Map<string, Set<SseClient>>();

  const emitSse = (jobId: string, event: string, data: unknown) => {
    const clients = sseSubscribers.get(jobId);
    if (!clients || clients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      if (!client.res.writableEnded) {
        client.res.write(payload);
      }
    }
    if (event === "done" || event === "error") {
      for (const client of clients) {
        if (!client.res.writableEnded) client.res.end();
      }
      sseSubscribers.delete(jobId);
    }
  };

  const server = createServer(async (req, res) => {
    applyCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const pathname = url.pathname;
    const method = req.method ?? "GET";

    try {
      // 1. Health check
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          name: "screenforge",
          version: SCREENFORGE_VERSION,
          mode: "local-studio",
          ffmpegAvailable: ffmpegInfo.available,
          ffmpegVersion: ffmpegInfo.version,
          projectCount: store.countProjects(),
          dbPath: store.path,
        });
        return;
      }

      // 2. Projects collection
      if (method === "GET" && pathname === "/api/projects") {
        sendJson(res, 200, { projects: store.listProjects() });
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const body = await readJsonBody(req);
        let project: ScreenForgeProject;
        if (body.template === "demo") {
          const id =
            typeof body.id === "string" && body.id.trim()
              ? body.id.trim()
              : `demo-${Date.now().toString(36)}`;
          project = createDemoProject({
            id,
            name: typeof body.name === "string" ? body.name : undefined,
          });
        } else {
          project = normalizeProject(body as Partial<ScreenForgeProject>);
        }
        const saved = store.saveProject(project);
        sendJson(res, 201, { project: saved });
        return;
      }

      // 3. Render job lookup & SSE stream
      const renderStreamMatch = pathname.match(/^\/api\/renders\/([^/]+)\/stream$/);
      if (method === "GET" && renderStreamMatch) {
        const jobId = decodeURIComponent(renderStreamMatch[1]!);
        const job = store.getRenderJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: `Render job '${jobId}' not found.` });
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(`event: progress\ndata: ${JSON.stringify(job)}\n\n`);
        if (job.status === "completed") {
          res.write(`event: done\ndata: ${JSON.stringify(job)}\n\n`);
          res.end();
          return;
        }
        if (job.status === "failed") {
          res.write(`event: error\ndata: ${JSON.stringify(job)}\n\n`);
          res.end();
          return;
        }
        const client: SseClient = { res };
        let set = sseSubscribers.get(jobId);
        if (!set) {
          set = new Set();
          sseSubscribers.set(jobId, set);
        }
        set.add(client);
        req.on("close", () => {
          set?.delete(client);
          if (set && set.size === 0) sseSubscribers.delete(jobId);
        });
        return;
      }

      if (method === "GET" && pathname === "/api/renders") {
        const projectId = url.searchParams.get("projectId") ?? undefined;
        sendJson(res, 200, { jobs: store.listRenderJobs(projectId) });
        return;
      }

      const renderDownloadMatch = pathname.match(/^\/api\/renders\/([^/]+)\/download$/);
      if (method === "GET" && renderDownloadMatch) {
        const jobId = decodeURIComponent(renderDownloadMatch[1]!);
        const job = store.getRenderJob(jobId);
        if (!job || job.status !== "completed" || !job.outputPath || !existsSync(job.outputPath)) {
          sendJson(res, 404, { error: `Rendered artifact for job '${jobId}' is not available.` });
          return;
        }
        const data = readFileSync(job.outputPath);
        const ext = extname(job.outputPath).toLowerCase();
        const mime = MIME_TYPES[ext] ?? "application/octet-stream";
        const fileName = `${job.projectId}-${job.preset}${ext || ".mp4"}`.replace(/[^a-zA-Z0-9._-]/g, "_");
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": data.byteLength,
          "Content-Disposition": `attachment; filename="${fileName}"`,
          "Cache-Control": "no-store",
        });
        res.end(data);
        return;
      }

      const renderByIdMatch = pathname.match(/^\/api\/renders\/([^/]+)$/);
      if (method === "GET" && renderByIdMatch) {
        const jobId = decodeURIComponent(renderByIdMatch[1]!);
        const job = store.getRenderJob(jobId);
        if (!job) {
          sendJson(res, 404, { error: `Render job '${jobId}' not found.` });
          return;
        }
        sendJson(res, 200, { job });
        return;
      }

      // 4. Project sub-routes: /api/projects/:id/...
      const projectMatch = pathname.match(/^\/api\/projects\/([^/]+)(\/.*)?$/);
      if (projectMatch) {
        const projectId = decodeURIComponent(projectMatch[1]!);
        const subPath = projectMatch[2] ?? "";

        if (subPath === "" && method === "GET") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          sendJson(res, 200, { project, missingMedia: await missingBindings(project, assetsDir) });
          return;
        }

        if (subPath === "/media" && ["POST", "GET", "HEAD"].includes(method)) {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: "Open or save a project before adding media." });
            return;
          }
          const kind = mediaKind(url.searchParams.get("kind"), req.headers["content-type"]);
          if (method === "POST") {
            const asset = await registerMedia(req, assetsDir, kind);
            // Re-read after an upload so a concurrent edit or another track isn't overwritten.
            const current = store.getProject(projectId);
            if (!current) { sendJson(res, 404, { error: "This project has been deleted." }); return; }
            const updated = store.saveProject(bindMedia(current, kind, asset));
            sendJson(res, 201, { assetId: asset.assetId, asset, project: updated });
          } else {
            const asset = boundAsset(project, assetsDir, kind);
            const requested = url.searchParams.get("assetId");
            if (!asset || (requested && requested !== asset.assetId)) {
              sendJson(res, 404, { error: `Missing ${kind}. Relink the file in Studio.` });
              return;
            }
            if (!await streamAsset(req, res, asset)) {
              sendJson(res, 404, { error: `Missing or changed ${kind}. Relink the original file in Studio.` });
            }
          }
          return;
        }

        if (subPath === "" && method === "PUT") {
          const body = await readJsonBody(req);
          const existing = store.getProject(projectId);
          const merged = normalizeProject({
            ...(existing ?? {}),
            ...(body as Partial<ScreenForgeProject>),
            id: projectId,
            updatedAt: new Date().toISOString(),
          });
          const saved = store.saveProject(merged);
          sendJson(res, 200, { project: saved });
          return;
        }

        if (subPath === "" && method === "DELETE") {
          const deleted = store.deleteProject(projectId);
          if (!deleted) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          sendJson(res, 200, { deleted: true, id: projectId });
          return;
        }

        // POST /api/projects/:id/auto-zoom
        if (subPath === "/auto-zoom" && method === "POST") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const body = await readJsonBody(req);
          const nextSourceProject: ScreenForgeProject = body.cursorTrack
            ? { ...project, cursorTrack: parseCursorTrack(body.cursorTrack) }
            : project;
          const optionsObj = (body.options ?? body) as AutoZoomOptions;
          const { project: updated, result } = applyAutoZoomToProject(nextSourceProject, optionsObj);
          const saved = store.saveProject(updated);
          sendJson(res, 200, {
            project: saved,
            zoomClips: result.zoomClips,
            keystrokes: result.keystrokes,
            hotspots: result.hotspots,
          });
          return;
        }

        // POST /api/projects/:id/silence-cut
        if (subPath === "/silence-cut" && method === "POST") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const body = await readJsonBody(req);
          const enabled = body.enabled !== false;
          const thresholdDb = typeof body.thresholdDb === "number" ? body.thresholdDb : -34;
          const minSilenceMs = typeof body.minSilenceMs === "number" ? body.minSilenceMs : 450;
          const paddingMs = typeof body.paddingMs === "number" ? body.paddingMs : 120;

          let silenceRegions = project.audio.silenceRegions;
          let waveformPeaks = project.audio.waveformPeaks;

          if (typeof body.wavBase64 === "string" && body.wavBase64.length > 0) {
            const bytes = Buffer.from(body.wavBase64, "base64");
            const analysis = detectSilenceFromWav(bytes, { thresholdDb, minSilenceMs, paddingMs });
            silenceRegions = analysis.silenceRegions;
            waveformPeaks = analysis.waveformPeaks;
          } else if (typeof body.audioPath === "string" && existsSync(body.audioPath)) {
            const bytes = readFileSync(body.audioPath);
            const analysis = detectSilenceFromWav(bytes, { thresholdDb, minSilenceMs, paddingMs });
            silenceRegions = analysis.silenceRegions;
            waveformPeaks = analysis.waveformPeaks;
          } else if (silenceRegions.length === 0 && waveformPeaks.length > 0) {
            const analysis = detectSilenceFromPeaks(waveformPeaks, project.source.durationMs, {
              thresholdDb,
              minSilenceMs,
              paddingMs,
            });
            silenceRegions = analysis.silenceRegions;
          }

          const { project: updated, report } = toggleProjectSilenceCut({
            ...project,
            audio: { ...project.audio, waveformPeaks, silenceRegions },
          }, enabled);
          const segments = updated.videoSegments;
          const saved = store.saveProject(updated);
          sendJson(res, 200, {
            project: saved,
            silenceRegions,
            videoSegments: segments,
            report,
            savedMs: report.savedMs,
            savedPct: report.savedPct,
          });
          return;
        }

        // POST /api/projects/:id/render
        if (subPath === "/render" && method === "POST") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const body = await readJsonBody(req);
          const preset = (
            body.preset === "4k" || body.preset === "webm" || body.preset === "gif"
              ? body.preset
              : "1080p"
          ) as RenderPreset;
          const fps = typeof body.fps === "number" ? body.fps : preset === "gif" ? 15 : 60;
          const dryRun = Boolean(body.dryRun);
          let settings;
          try {
            settings = renderSettings(body.encoder, body.audioMastering);
          } catch (error) {
            sendJson(res, 400, { error: (error as Error).message });
            return;
          }
          const source = project.source;
          const bound = boundAsset(project, assetsDir, "video");
          const inputVideoPath = typeof body.inputVideoPath === "string" ? body.inputVideoPath
            : source.assetId ? bound?.path : source.videoPath;
          const useSyntheticInput = typeof body.useSyntheticInput === "boolean" ? body.useSyntheticInput
            : !inputVideoPath && !source.assetId && !source.videoPath && source.syntheticDemo === true;
          const missing = (await missingBindings(project, assetsDir, !dryRun)).filter((kind) =>
            kind === "video" ? !useSyntheticInput && Boolean(source.assetId || !inputVideoPath || !existsSync(inputVideoPath))
              : kind === "webcam" ? project.webcam.enabled : preset !== "gif");
          if (!dryRun && (!useSyntheticInput && (!inputVideoPath || !existsSync(inputVideoPath)) || missing.length)) {
            sendJson(res, 422, { error: `Missing or changed ${missing.join(", ") || "video"}. Relink the file in Studio before exporting.` });
            return;
          }
          const camera = boundAsset(project, assetsDir, "webcam");
          const audio = boundAsset(project, assetsDir, "audio");
          if (camera) source.webcamPath = camera.path;
          if (audio) project.audio.sourcePath = audio.path;

          const jobId = `render-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
          const ext = preset === "gif" ? "gif" : preset === "webm" ? "webm" : "mp4";
          mkdirSync(renderOutputDir, { recursive: true });
          const outputPath =
            typeof body.outputPath === "string"
              ? resolve(body.outputPath)
              : join(renderOutputDir, `${project.id}-${jobId}.${ext}`);

          const plan = buildFfmpegRenderPlan(project, {
            ...settings,
            preset,
            fps,
            inputVideoPath,
            outputPath,
            useSyntheticInput,
            hasAudio: Boolean(audio || bound?.probe.hasAudio),
          });

          const now = new Date().toISOString();
          const initialJob: RenderJobRecord = {
            id: jobId,
            projectId: project.id,
            preset,
            fps: plan.fps,
            status: dryRun ? "completed" : "queued",
            progress: dryRun ? 100 : 0,
            outputPath,
            error: null,
            filtergraph: plan.passes[0]?.filterComplex ?? null,
            cliCommand: plan.cliCommand,
            createdAt: now,
            updatedAt: now,
          };
          store.createRenderJob(initialJob);

          if (!dryRun) {
            void (async () => {
              const running = store.updateRenderJob(jobId, { status: "running", progress: 2 });
              if (running) emitSse(jobId, "progress", running);
              try {
                const renderRes = await renderProjectWithFfmpeg(project, {
                  ...settings,
                  preset,
                  fps: plan.fps,
                  inputVideoPath,
                  outputPath,
                  useSyntheticInput,
                  onProgress: (ev) => {
                    const updated = store.updateRenderJob(jobId, {
                      status: "running",
                      progress: Math.min(99, ev.progress),
                    });
                    if (updated) {
                      emitSse(jobId, "progress", {
                        ...updated,
                        frame: ev.frame,
                        outTimeMs: ev.outTimeMs,
                        passName: ev.passName,
                      });
                    }
                  },
                });
                const done = store.updateRenderJob(jobId, {
                  status: "completed",
                  progress: 100,
                  outputPath: renderRes.outputPath,
                  encoder: renderRes.encoder ?? undefined,
                  encoderFallback: renderRes.encoderFallback,
                  audioMastering: renderRes.audioMastering,
                  filtergraph: renderRes.plan.passes[0]?.filterComplex ?? null,
                });
                if (done) {
                  emitSse(jobId, "done", {
                    ...done,
                    bytesWritten: renderRes.bytesWritten,
                    elapsedMs: renderRes.elapsedMs,
                  });
                }
              } catch (err) {
                const failed = store.updateRenderJob(jobId, {
                  status: "failed",
                  error: (err as Error).message,
                });
                if (failed) emitSse(jobId, "error", failed);
              }
            })();
          }

          sendJson(res, 202, { job: initialJob, plan });
          return;
        }

        // GET /api/projects/:id/export/fcpxml
        if (subPath === "/export/fcpxml" && method === "GET") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const xml = exportFcpxml(project);
          sendText(res, 200, xml, "application/xml; charset=utf-8", `${project.id}.fcpxml`);
          return;
        }

        // GET /api/projects/:id/export/shot-manifest
        if (subPath === "/export/shot-manifest" && method === "GET") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const manifest = exportShotManifest(project);
          sendText(
            res,
            200,
            `${JSON.stringify(manifest, null, 2)}\n`,
            "application/json; charset=utf-8",
            `${project.id}.shot-manifest.json`,
          );
          return;
        }

        // GET /api/projects/:id/export/cutstudio-overlay
        if (subPath === "/export/cutstudio-overlay" && method === "GET") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const fpsParam = url.searchParams.get("fps");
          const overlay = exportCutStudioOverlay(project, {
            fps: fpsParam ? Number(fpsParam) : undefined,
          });
          sendText(
            res,
            200,
            `${JSON.stringify(overlay, null, 2)}\n`,
            "application/json; charset=utf-8",
            `${project.id}.cutstudio.overlay.v1.json`,
          );
          return;
        }

        // GET /api/projects/:id/export/captions?format=srt|vtt
        if (subPath === "/export/captions" && method === "GET") {
          const project = store.getProject(projectId);
          if (!project) {
            sendJson(res, 404, { error: `Project '${projectId}' not found.` });
            return;
          }
          const fmt = url.searchParams.get("format") === "vtt" ? "vtt" : "srt";
          const content =
            fmt === "vtt"
              ? exportVtt(project.audio.captions, project.videoSegments)
              : exportSrt(project.audio.captions, project.videoSegments);
          const contentType = fmt === "vtt" ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
          sendText(res, 200, content, contentType, `${project.id}.${fmt}`);
          return;
        }
      }

      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: `Unknown API route: ${method} ${pathname}` });
        return;
      }

      // 5. Static serving of built `docs/` Studio UI
      if (method === "GET" || method === "HEAD") {
        if (!existsSync(staticDir)) {
          sendText(
            res,
            200,
            `<!doctype html><html><head><meta charset="utf-8"><title>ScreenForge Studio API</title></head><body style="font-family:system-ui;background:#0C0E12;color:#E5E7EB;padding:32px"><h1>ScreenForge Local Studio v${SCREENFORGE_VERSION}</h1><p>API ready at <code>/api/health</code>. Build web UI into <code>docs/</code> to serve the interactive NLE Studio here.</p></body></html>`,
            "text/html; charset=utf-8",
          );
          return;
        }

        const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const safePath = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
        let candidate = resolve(staticDir, safePath);
        if (!candidate.startsWith(staticDir)) {
          sendJson(res, 403, { error: "Forbidden path." });
          return;
        }

        if (existsSync(candidate) && statSync(candidate).isDirectory()) {
          candidate = join(candidate, "index.html");
        }

        if (!existsSync(candidate) && !extname(candidate)) {
          candidate = join(staticDir, "index.html");
        }

        if (!existsSync(candidate) || !statSync(candidate).isFile()) {
          sendText(res, 404, "Not Found", "text/plain; charset=utf-8");
          return;
        }

        const data = readFileSync(candidate);
        const mime = MIME_TYPES[extname(candidate).toLowerCase()] ?? "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": mime,
          "Content-Length": data.byteLength,
          "Cache-Control": candidate.endsWith(".html") ? "no-cache" : "public, max-age=3600",
        });
        if (method === "HEAD") {
          res.end();
        } else {
          res.end(data);
        }
        return;
      }

      sendJson(res, 405, { error: "Method Not Allowed" });
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
  });

  const close = async () => {
    for (const clients of sseSubscribers.values()) {
      for (const client of clients) {
        if (!client.res.writableEnded) client.res.end();
      }
    }
    sseSubscribers.clear();
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
    store.close();
  };

  return { server, store, close };
}

export async function startStudioServer(
  options: StudioServerOptions = {},
): Promise<StudioServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 4190;
  const { server, store, close } = await createStudioServer(options);

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  const baseUrl = `http://${host}:${actualPort}`;

  return {
    server,
    store,
    port: actualPort,
    host,
    baseUrl,
    close,
  };
}
