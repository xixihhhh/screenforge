/**
 * Multi-Project SQLite Persistence Store powered by `sql.js` (WASM SQLite — zero native `node-gyp`).
 *
 * Persists `.sforge.json` projects and async FFmpeg render job records to
 * `.screenforge/projects.sqlite` (or `:memory:` for fast isolated testing)
 * with atomic temp-file-and-rename commits.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";
import {
  type ProjectSummary,
  type RenderPreset,
  type ScreenForgeProject,
  normalizeProject,
} from "../types/project.js";
import { createDemoProject } from "../engine/demo-project.js";
import { getTimelineDurationMs } from "../engine/timeline.js";

export type RenderJobStatus = "queued" | "running" | "completed" | "failed";

export interface RenderJobRecord {
  id: string;
  projectId: string;
  preset: RenderPreset;
  fps: number;
  status: RenderJobStatus;
  progress: number;
  outputPath: string | null;
  error: string | null;
  encoder?: string;
  encoderFallback?: string;
  audioMastering?: string;
  filtergraph: string | null;
  cliCommand: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectStoreOptions {
  /** Path to `.screenforge/projects.sqlite` or `":memory:"` */
  dbPath?: string;
  /** Automatically seed the 16s interactive demo project on first launch (default: true) */
  seedDemoIfEmpty?: boolean;
}

let cachedSqlJsPromise: Promise<SqlJsStatic> | null = null;

function loadSqlJs(): Promise<SqlJsStatic> {
  if (!cachedSqlJsPromise) {
    const req = createRequire(import.meta.url);
    const wasmPath = req.resolve("sql.js/dist/sql-wasm.wasm");
    cachedSqlJsPromise = initSqlJs({
      locateFile: () => wasmPath,
    });
  }
  return cachedSqlJsPromise;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  schema_version TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  zoom_count INTEGER NOT NULL,
  segment_count INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS render_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  preset TEXT NOT NULL,
  fps INTEGER NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL,
  output_path TEXT,
  error TEXT,
  filtergraph TEXT,
  cli_command TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_updated ON projects(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_render_jobs_project ON render_jobs(project_id, created_at DESC);
`;

export class ProjectStore {
  private readonly db: Database;
  private readonly dbPath: string;
  private readonly isMemory: boolean;
  private closed = false;

  private constructor(db: Database, dbPath: string) {
    this.db = db;
    this.dbPath = dbPath;
    this.isMemory = dbPath === ":memory:";
  }

  static async open(options: ProjectStoreOptions = {}): Promise<ProjectStore> {
    const dbPath =
      options.dbPath === ":memory:"
        ? ":memory:"
        : resolve(options.dbPath ?? ".screenforge/projects.sqlite");
    const SQL = await loadSqlJs();

    let db: Database;
    if (dbPath !== ":memory:" && existsSync(dbPath)) {
      const bytes = readFileSync(dbPath);
      db = new SQL.Database(bytes);
    } else {
      db = new SQL.Database();
    }

    db.run(SCHEMA_SQL);
    const columns = db.exec("PRAGMA table_info(render_jobs)")[0]!.values;
    for (const name of ["encoder", "encoder_fallback", "audio_mastering"]) {
      if (!columns.some(column => column[1] === name)) db.run(`ALTER TABLE render_jobs ADD COLUMN ${name} TEXT`);
    }
    const store = new ProjectStore(db, dbPath);

    if (options.seedDemoIfEmpty !== false && store.countProjects() === 0) {
      store.saveProject(createDemoProject());
    } else if (dbPath !== ":memory:" && !existsSync(dbPath)) {
      store.flush();
    }

    return store;
  }

  get path(): string {
    return this.dbPath;
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("ProjectStore has been closed.");
    }
  }

  flush(): void {
    this.assertOpen();
    if (this.isMemory) return;
    mkdirSync(dirname(this.dbPath), { recursive: true });
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, Buffer.from(data));
    renameSync(tmpPath, this.dbPath);
  }

  countProjects(): number {
    this.assertOpen();
    const stmt = this.db.prepare("SELECT COUNT(*) as cnt FROM projects");
    try {
      stmt.step();
      const row = stmt.getAsObject() as { cnt?: number };
      return Number(row.cnt ?? 0);
    } finally {
      stmt.free();
    }
  }

  listProjects(): ProjectSummary[] {
    this.assertOpen();
    const stmt = this.db.prepare(`
      SELECT id, name, description, schema_version, aspect_ratio, duration_ms, zoom_count, segment_count, created_at, updated_at
      FROM projects
      ORDER BY updated_at DESC, id ASC
    `);
    const out: ProjectSummary[] = [];
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject() as Record<string, unknown>;
        out.push({
          id: String(row.id),
          name: String(row.name),
          ...(row.description ? { description: String(row.description) } : {}),
          schemaVersion: String(row.schema_version),
          aspectRatio: String(row.aspect_ratio) as ProjectSummary["aspectRatio"],
          durationMs: Number(row.duration_ms),
          zoomCount: Number(row.zoom_count),
          segmentCount: Number(row.segment_count),
          createdAt: String(row.created_at),
          updatedAt: String(row.updated_at),
        });
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  getProject(id: string): ScreenForgeProject | null {
    this.assertOpen();
    const stmt = this.db.prepare("SELECT data_json FROM projects WHERE id = ?");
    try {
      stmt.bind([id]);
      if (!stmt.step()) return null;
      const row = stmt.getAsObject() as { data_json?: string };
      if (!row.data_json) return null;
      return normalizeProject(JSON.parse(row.data_json) as Partial<ScreenForgeProject>);
    } finally {
      stmt.free();
    }
  }

  saveProject(input: ScreenForgeProject): ScreenForgeProject {
    this.assertOpen();
    const normalized = normalizeProject(input);
    const durationMs = getTimelineDurationMs(normalized);
    const json = JSON.stringify(normalized);

    this.db.run(
      `
      INSERT INTO projects (
        id, name, description, schema_version, aspect_ratio,
        duration_ms, zoom_count, segment_count, data_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        schema_version = excluded.schema_version,
        aspect_ratio = excluded.aspect_ratio,
        duration_ms = excluded.duration_ms,
        zoom_count = excluded.zoom_count,
        segment_count = excluded.segment_count,
        data_json = excluded.data_json,
        updated_at = excluded.updated_at
      `,
      [
        normalized.id,
        normalized.name,
        normalized.description ?? null,
        normalized.schemaVersion,
        normalized.stage.aspectRatio,
        durationMs,
        normalized.zoomClips.length,
        normalized.videoSegments.length,
        json,
        normalized.createdAt,
        normalized.updatedAt,
      ],
    );
    this.flush();
    return normalized;
  }

  deleteProject(id: string): boolean {
    this.assertOpen();
    const existing = this.getProject(id);
    if (!existing) return false;
    this.db.run("DELETE FROM projects WHERE id = ?", [id]);
    this.db.run("DELETE FROM render_jobs WHERE project_id = ?", [id]);
    this.flush();
    return true;
  }

  createRenderJob(job: RenderJobRecord): RenderJobRecord {
    this.assertOpen();
    this.db.run(
      `
      INSERT INTO render_jobs (
        id, project_id, preset, fps, status, progress,
        output_path, error, filtergraph, cli_command, created_at, updated_at, encoder, encoder_fallback, audio_mastering
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        job.id,
        job.projectId,
        job.preset,
        job.fps,
        job.status,
        job.progress,
        job.outputPath,
        job.error,
        job.filtergraph,
        job.cliCommand,
        job.createdAt,
        job.updatedAt,
        job.encoder ?? null, job.encoderFallback ?? null, job.audioMastering ?? null,
      ],
    );
    this.flush();
    return job;
  }

  updateRenderJob(
    id: string,
    patch: Partial<Pick<RenderJobRecord, "status" | "progress" | "outputPath" | "error" | "updatedAt" | "encoder" | "encoderFallback" | "audioMastering" | "filtergraph">>,
  ): RenderJobRecord | null {
    this.assertOpen();
    const existing = this.getRenderJob(id);
    if (!existing) return null;
    const next: RenderJobRecord = {
      ...existing,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    };
    this.db.run(
      `
      UPDATE render_jobs
      SET status = ?, progress = ?, output_path = ?, error = ?, updated_at = ?,
          encoder = ?, encoder_fallback = ?, audio_mastering = ?, filtergraph = ?
      WHERE id = ?
      `,
      [next.status, next.progress, next.outputPath, next.error, next.updatedAt,
        next.encoder ?? null, next.encoderFallback ?? null, next.audioMastering ?? null, next.filtergraph, id],
    );
    this.flush();
    return next;
  }

  getRenderJob(id: string): RenderJobRecord | null {
    this.assertOpen();
    const stmt = this.db.prepare("SELECT * FROM render_jobs WHERE id = ?");
    try {
      stmt.bind([id]);
      if (!stmt.step()) return null;
      return rowToRenderJob(stmt.getAsObject() as Record<string, unknown>);
    } finally {
      stmt.free();
    }
  }

  listRenderJobs(projectId?: string): RenderJobRecord[] {
    this.assertOpen();
    const sql = projectId
      ? "SELECT * FROM render_jobs WHERE project_id = ? ORDER BY created_at DESC"
      : "SELECT * FROM render_jobs ORDER BY created_at DESC";
    const stmt = this.db.prepare(sql);
    const out: RenderJobRecord[] = [];
    try {
      if (projectId) stmt.bind([projectId]);
      while (stmt.step()) {
        out.push(rowToRenderJob(stmt.getAsObject() as Record<string, unknown>));
      }
    } finally {
      stmt.free();
    }
    return out;
  }

  close(): void {
    if (this.closed) return;
    if (!this.isMemory) {
      this.flush();
    }
    this.db.close();
    this.closed = true;
  }
}

function rowToRenderJob(row: Record<string, unknown>): RenderJobRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    preset: String(row.preset) as RenderPreset,
    fps: Number(row.fps),
    status: String(row.status) as RenderJobStatus,
    progress: Number(row.progress),
    outputPath: row.output_path ? String(row.output_path) : null,
    error: row.error ? String(row.error) : null,
    encoder: row.encoder ? String(row.encoder) : undefined,
    encoderFallback: row.encoder_fallback ? String(row.encoder_fallback) : undefined,
    audioMastering: row.audio_mastering ? String(row.audio_mastering) : undefined,
    filtergraph: row.filtergraph ? String(row.filtergraph) : null,
    cliCommand: row.cli_command ? String(row.cli_command) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
