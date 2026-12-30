/**
 * Dual-Mode Studio Bridge:
 * - Auto-detects local `screenforge studio` server via relative `./api/health`
 *   (returning `mode: "local-studio"` on server, or `mode: "browser-offline"` on static/GitHub Pages
 *   with ZERO 404 console errors!).
 * - Provides SQLite project CRUD, live SSE FFmpeg render queue subscription,
 *   and 100% offline browser file download helpers.
 */
import {
  type AudioMastering,
  type EncoderPreference,
  type MediaKind,
  type ProjectSummary,
  type RenderPreset,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
} from "../../../src/browser-engine.js";

export interface StudioHealth {
  ok: boolean;
  name: string;
  version: string;
  mode: "local-studio" | "browser-offline";
  ffmpegAvailable: boolean;
  ffmpegVersion?: string | null;
  projectCount?: number;
}

export interface StudioRenderJob {
  id: string;
  projectId: string;
  preset: RenderPreset;
  fps: number;
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  outputPath: string | null;
  error: string | null;
  cliCommand?: string | null;
  frame?: number;
  passName?: string;
  encoder?: string;
  encoderFallback?: string;
  audioMastering?: AudioMastering;
  bytesWritten?: number;
  elapsedMs?: number;
}

export async function probeStudioHealth(): Promise<StudioHealth> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1800);
    const res = await fetch("./api/health", {
      cache: "no-store",
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    if (!res.ok) {
      return {
        ok: true,
        name: "screenforge",
        version: SCREENFORGE_VERSION,
        mode: "browser-offline",
        ffmpegAvailable: false,
      };
    }
    const data = (await res.json()) as Partial<StudioHealth>;
    if (data.mode === "local-studio") {
      return {
        ok: true,
        name: data.name ?? "screenforge",
        version: data.version ?? SCREENFORGE_VERSION,
        mode: "local-studio",
        ffmpegAvailable: Boolean(data.ffmpegAvailable),
        ffmpegVersion: data.ffmpegVersion ?? null,
        projectCount: data.projectCount ?? 0,
      };
    }
  } catch {
    // Offline or static environment fallback
  }
  return {
    ok: true,
    name: "screenforge",
    version: SCREENFORGE_VERSION,
    mode: "browser-offline",
    ffmpegAvailable: false,
  };
}

export async function apiListProjects(): Promise<ProjectSummary[]> {
  const res = await fetch("/api/projects", { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to list projects (${res.status})`);
  const data = (await res.json()) as { projects: ProjectSummary[] };
  return data.projects ?? [];
}

export async function apiOpenProject(id: string): Promise<{ project: ScreenForgeProject; missingMedia: MediaKind[] }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load project '${id}' (${res.status})`);
  const data = (await res.json()) as { project: ScreenForgeProject; missingMedia?: MediaKind[] };
  return { project: data.project, missingMedia: data.missingMedia ?? [] };
}

export function apiMediaUrl(projectId: string, kind: MediaKind, assetId: string) {
  return `/api/projects/${encodeURIComponent(projectId)}/media?kind=${kind}&assetId=${encodeURIComponent(assetId)}`;
}

export async function apiUploadMedia(projectId: string, kind: MediaKind, blob: Blob): Promise<ScreenForgeProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/media?kind=${kind}`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "application/octet-stream" },
    body: blob,
  });
  const result = await res.json() as { project: ScreenForgeProject; error?: string };
  if (!res.ok) throw new Error(result.error || "Could not save this recording.");
  return result.project;
}

export async function apiCreateDemoProject(name?: string): Promise<ScreenForgeProject> {
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ template: "demo", ...(name ? { name } : {}) }),
  });
  if (!res.ok) throw new Error(`Failed to create project (${res.status})`);
  const data = (await res.json()) as { project: ScreenForgeProject };
  return data.project;
}

export async function apiSaveProject(project: ScreenForgeProject): Promise<ScreenForgeProject> {
  const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(project),
  });
  if (!res.ok) throw new Error(`Failed to save project (${res.status})`);
  const data = (await res.json()) as { project: ScreenForgeProject };
  return data.project;
}

export async function apiStartRender(
  projectId: string,
  options: { preset: RenderPreset; fps: number; encoder: EncoderPreference; audioMastering: AudioMastering; useSyntheticInput?: boolean },
): Promise<{ job: StudioRenderJob }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  if (!res.ok) throw new Error((await res.json()).error ?? `Render start failed (${res.status})`);
  return (await res.json()) as { job: StudioRenderJob };
}

export function subscribeRenderStream(
  jobId: string,
  callbacks: {
    onProgress: (job: StudioRenderJob) => void;
    onDone: (job: StudioRenderJob) => void;
    onError: (message: string, job?: StudioRenderJob) => void;
  },
): () => void {
  const es = new EventSource(`/api/renders/${encodeURIComponent(jobId)}/stream`);
  const parseData = (ev: MessageEvent): StudioRenderJob | null => {
    try {
      return JSON.parse(String(ev.data)) as StudioRenderJob;
    } catch {
      return null;
    }
  };
  es.addEventListener("progress", (ev) => {
    const job = parseData(ev as MessageEvent);
    if (job) callbacks.onProgress(job);
  });
  es.addEventListener("done", (ev) => {
    const job = parseData(ev as MessageEvent);
    if (job) callbacks.onDone(job);
    es.close();
  });
  es.addEventListener("error", (ev) => {
    const job = ev instanceof MessageEvent ? parseData(ev) : null;
    callbacks.onError(job?.error ?? "Render stream closed unexpectedly.", job ?? undefined);
    es.close();
  });
  return () => es.close();
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  downloadBlob(filename, blob);
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
