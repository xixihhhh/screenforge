#!/usr/bin/env node
/**
 * ScreenForge CLI (`screenforge`).
 *
 * Symlink-safe entrypoint (`realpathSync`) for Homebrew, global npm, and `npx --package`.
 */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type KeystrokePosition,
  type RenderPreset,
  SCREENFORGE_VERSION,
  type ScreenForgeProject,
  type SpringPreset,
  type StudioPresentationPatch,
  type WallpaperPresetId,
  type WindowFrameStyle,
  applyStudioPresentation,
  normalizeProject,
} from "../types/project.js";
import { generateAutoZoom, parseCursorTrack } from "../engine/auto-zoom.js";
import { importPageTelemetry, telemetryEdits } from "../telemetry/import.js";
import { createDemoProject } from "../engine/demo-project.js";
import { detectSilenceFromWav } from "../engine/silence-cut.js";
import { exportFcpxml } from "../export/fcpxml.js";
import { exportShotManifest } from "../export/shot-manifest.js";
import { exportCutStudioOverlay } from "../export/cutstudio-overlay.js";
import { renderSettings } from "../render/ffmpeg-plan.js";
import { renderProjectWithFfmpeg } from "../render/ffmpeg-renderer.js";
import { startMcpStdioServer } from "../mcp/server.js";
import { startStudioServer } from "../server/index.js";

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (t) => process.stdout.write(t),
  stderr: (t) => process.stderr.write(t),
};

export function formatHelpText(): string {
  return `ScreenForge v${SCREENFORGE_VERSION} — Open-Source Cross-Platform Screen Studio
Spring-Physics Auto-Zoom NLE Timeline, Studio Bezels & 3D Tilt, Keystroke HUD, Silence Cut, FCPXML v1.10 & 4K FFmpeg Renderer.

Usage:
  screenforge studio [--port 4190] [--host 127.0.0.1] [--db .screenforge/projects.sqlite] [--static docs]
  screenforge present <project.sforge.json> -o <out.sforge.json> [--bezel none|macos-window|browser-chrome|phone-frame] [--wallpaper <preset>] [--window-title <title>] [--window-url <url>] [--tilt-3d on|off] [--tilt-strength 0..1] [--spotlight on|off] [--spotlight-strength 0..1] [--spotlight-radius 0.08..0.55] [--keystroke-hud on|off] [--keystroke-position bottom-left|bottom-center|bottom-right] [--keystroke-duration <ms>] [--keystroke-fade <ms>]
  screenforge render <project.sforge.json> -o <out.mp4|out.gif|out.webm> [--input <video.mp4>] [--res 1080p|4k|webm|gif] [--fps 30|60] [--encoder auto|software|hardware] [--audio-mastering off|podcast-16lufs|clean-voice] [--bezel ...] [--wallpaper ...] [--tilt-3d on|off] [--tilt-strength 0..1] [--spotlight on|off] [--spotlight-strength 0..1] [--spotlight-radius 0.08..0.55] [--keystroke-hud on|off] [--keystroke-position ...] [--keystroke-duration <ms>] [--synthetic] [--dry-run] [--json]
  screenforge import-telemetry <project.sforge.json> <demo.sforge-telemetry.json> -o <edited.sforge.json> [--offset-ms 0] [--keystroke-position bottom-left|bottom-center|bottom-right] [--keystroke-duration 1250]
  screenforge auto-zoom <cursor.json> [-o <out.json>] [--min-scale 1.55] [--max-scale 2.35] [--preset smooth]
  screenforge silence-cut <audio.wav> [-o <out.json>] [--threshold -34] [--min-silence 450] [--padding 120]
  screenforge export-fcpxml <project.sforge.json> [-o <out.fcpxml>] [--fps 60]
  screenforge export-manifest <project.sforge.json> [-o <out.shot-manifest.json>]
  screenforge export-cutstudio <project.sforge.json> [-o <out.cutstudio.overlay.v1.json>] [--fps 60] [--track-id v2-screenforge-overlay]
  screenforge init-demo <out.sforge.json> [--name "Demo"] [--silence-cut] [--bezel ...] [--wallpaper ...] [--tilt-3d on|off] [--tilt-strength 0..1] [--spotlight on|off] [--spotlight-strength 0..1] [--spotlight-radius 0.08..0.55] [--keystroke-position ...] [--keystroke-duration <ms>]
  screenforge mcp
  screenforge --version
  screenforge --help
`;
}

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseFlags(argv: readonly string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith("-")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (token.startsWith("-") && token.length === 2) {
      const key = token.slice(1);
      const next = argv[i + 1];
      if (key !== "h" && key !== "v" && next && !next.startsWith("-")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    const val = flags[k];
    if (typeof val === "string") return val;
  }
  return undefined;
}

function getNumberFlag(flags: Record<string, string | boolean>, ...keys: string[]): number | undefined {
  const s = getStringFlag(flags, ...keys);
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function getToggleFlag(
  flags: Record<string, string | boolean>,
  key: string,
  offKey?: string,
): boolean | undefined {
  if (offKey && flags[offKey] === true) return false;
  const val = flags[key];
  if (val === undefined) return undefined;
  if (typeof val === "boolean") return val;
  const lower = val.trim().toLowerCase();
  if (lower === "on" || lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "off" || lower === "false" || lower === "0" || lower === "no") return false;
  throw new Error(`Invalid boolean value '${val}' for --${key}. Use on or off.`);
}

function extractPresentationPatch(flags: Record<string, string | boolean>): StudioPresentationPatch | null {
  const patch: StudioPresentationPatch = {};
  const bezel = getStringFlag(flags, "bezel", "window-frame");
  if (bezel !== undefined) patch.bezel = bezel as WindowFrameStyle;
  const wallpaper = getStringFlag(flags, "wallpaper");
  if (wallpaper !== undefined) patch.wallpaperPreset = wallpaper as WallpaperPresetId;
  const bgHex = getStringFlag(flags, "bg", "background-hex");
  if (bgHex !== undefined) patch.backgroundHex = bgHex;
  const windowTitle = getStringFlag(flags, "window-title");
  if (windowTitle !== undefined) patch.windowTitle = windowTitle;
  const windowUrl = getStringFlag(flags, "window-url");
  if (windowUrl !== undefined) patch.windowUrl = windowUrl;
  const padding = getNumberFlag(flags, "padding");
  if (padding !== undefined) patch.paddingPct = padding;
  const cornerRadius = getNumberFlag(flags, "corner-radius");
  if (cornerRadius !== undefined) patch.cornerRadius = cornerRadius;
  const shadow = getNumberFlag(flags, "shadow");
  if (shadow !== undefined) patch.shadowStrength = shadow;
  const tiltEnabled = getToggleFlag(flags, "tilt-3d", "no-tilt-3d");
  if (tiltEnabled !== undefined) patch.tilt3dEnabled = tiltEnabled;
  const tiltStrength = getNumberFlag(flags, "tilt-strength");
  if (tiltStrength !== undefined) patch.tilt3dStrength = tiltStrength;
  const spotlightEnabled = getToggleFlag(flags, "spotlight", "no-spotlight");
  if (spotlightEnabled !== undefined) patch.spotlightEnabled = spotlightEnabled;
  const spotlightStrength = getNumberFlag(flags, "spotlight-strength");
  if (spotlightStrength !== undefined) patch.spotlightStrength = spotlightStrength;
  const spotlightRadius = getNumberFlag(flags, "spotlight-radius");
  if (spotlightRadius !== undefined) patch.spotlightRadius = spotlightRadius;
  const keystrokeEnabled = getToggleFlag(flags, "keystroke-hud", "no-keystroke-hud");
  if (keystrokeEnabled !== undefined) patch.keystrokeEnabled = keystrokeEnabled;
  const keystrokePosition = getStringFlag(flags, "keystroke-position");
  if (keystrokePosition !== undefined) patch.keystrokePosition = keystrokePosition as KeystrokePosition;
  const keystrokeDisplayMs = getNumberFlag(flags, "keystroke-duration");
  if (keystrokeDisplayMs !== undefined) patch.keystrokeDisplayMs = keystrokeDisplayMs;
  const keystrokeFadeMs = getNumberFlag(flags, "keystroke-fade");
  if (keystrokeFadeMs !== undefined) patch.keystrokeFadeMs = keystrokeFadeMs;

  return Object.keys(patch).length > 0 ? patch : null;
}

function loadProjectFile(projectPath: string): ScreenForgeProject {
  const raw = readFileSync(resolve(projectPath), "utf8");
  return normalizeProject(JSON.parse(raw) as Partial<ScreenForgeProject>);
}

function writeFileEnsureDir(filePath: string, content: string): string {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
  return abs;
}

export async function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): Promise<number> {
  const { positional, flags } = parseFlags(argv);
  const cmd = positional[0];

  if (flags.version || flags.v || cmd === "version") {
    io.stdout(`${SCREENFORGE_VERSION}\n`);
    return 0;
  }

  if (!cmd || flags.help || flags.h || cmd === "help") {
    io.stdout(formatHelpText());
    return 0;
  }

  try {
    switch (cmd) {
      case "init-demo": {
        const outPath = positional[1] ?? getStringFlag(flags, "o", "output");
        if (!outPath) {
          io.stderr("Usage: screenforge init-demo <out.sforge.json> [--name \"Demo\"]\n");
          return 1;
        }
        let project = createDemoProject({
          name: getStringFlag(flags, "name"),
          applySilenceCut: Boolean(flags["silence-cut"]),
        });
        const presPatch = extractPresentationPatch(flags);
        if (presPatch) {
          project = applyStudioPresentation(project, presPatch);
        }
        const abs = writeFileEnsureDir(outPath, `${JSON.stringify(project, null, 2)}\n`);
        io.stdout(
          `Created ScreenForge demo project: ${abs} (${project.zoomClips.length} zoom clips, ${project.keystrokes.length} keystrokes, ${project.audio.silenceRegions.length} silence regions)\n`,
        );
        return 0;
      }

      case "present": {
        const projectPath = positional[1];
        const outPath = getStringFlag(flags, "o", "output") ?? projectPath;
        if (!projectPath || !outPath) {
          io.stderr("Usage: screenforge present <project.sforge.json> [-o <out.sforge.json>] [--bezel ...] [--tilt-3d on|off] [--tilt-strength 0..1] [--keystroke-position ...] [--keystroke-duration <ms>]\n");
          return 1;
        }
        const patch = extractPresentationPatch(flags);
        if (!patch) {
          io.stderr("Provide at least one presentation flag (e.g. --bezel, --wallpaper, --tilt-3d, --tilt-strength, --keystroke-position, --keystroke-duration).\n");
          return 1;
        }
        const updated = applyStudioPresentation(loadProjectFile(projectPath), patch);
        const abs = writeFileEnsureDir(outPath, `${JSON.stringify(updated, null, 2)}\n`);
        if (flags.json) {
          io.stdout(`${JSON.stringify({ outputPath: abs, stage: updated.stage, keystrokeCount: updated.keystrokes.length }, null, 2)}\n`);
        } else {
          io.stdout(
            `Updated Studio presentation -> ${abs} (bezel: ${updated.stage.windowFrame}, tilt3d: ${updated.stage.tilt3dEnabled ? `${Math.round((updated.stage.tilt3dStrength ?? 0) * 100)}%` : "off"}, spotlight: ${updated.stage.spotlightEnabled !== false ? `${Math.round((updated.stage.spotlightStrength ?? 0) * 100)}%` : "off"}, keystrokeHud: ${updated.stage.keystrokeHud?.enabled ? `${updated.stage.keystrokeHud.position} ${updated.stage.keystrokeHud.displayMs}ms` : "off"})\n`,
          );
        }
        return 0;
      }

      case "import-telemetry": {
        const project = positional[1], track = positional[2], out = getStringFlag(flags, "o", "output");
        if (!project || !track || !out) throw new Error("Provide a project, telemetry file and -o edited.sforge.json.");
        const offset = flags["offset-ms"] === undefined ? 0 : Number(getStringFlag(flags, "offset-ms"));
        const keystrokePosition = getStringFlag(flags, "keystroke-position") as KeystrokePosition | undefined;
        const keystrokeDisplayMs = getNumberFlag(flags, "keystroke-duration");
        let edited = importPageTelemetry(loadProjectFile(project), readFileSync(resolve(track), "utf8"), offset, {
          keystrokePosition,
          keystrokeDisplayMs,
        });
        const presPatch = extractPresentationPatch(flags);
        if (presPatch) {
          edited = applyStudioPresentation(edited, presPatch);
        }
        writeFileEnsureDir(out, `${JSON.stringify(edited, null, 2)}\n`);
        io.stdout(`Imported ${edited.cursorTrack.events.length} events, ${edited.zoomClips.length} click zooms and ${edited.keystrokes.length} keystrokes.\n`);
        return 0;
      }

      case "auto-zoom": {
        const cursorPath = positional[1];
        if (!cursorPath) {
          io.stderr("Usage: screenforge auto-zoom <cursor.json> [-o <out.json>]\n");
          return 1;
        }
        const raw = readFileSync(resolve(cursorPath), "utf8");
        const incoming = JSON.parse(raw);
        const presetStr = getStringFlag(flags, "preset");
        const result = incoming?.format === "sforge-telemetry" ? telemetryEdits(incoming) : generateAutoZoom(parseCursorTrack(incoming), {
          minScale: getNumberFlag(flags, "min-scale"),
          maxScale: getNumberFlag(flags, "max-scale"),
          springPreset: presetStr as SpringPreset | undefined,
        });
        const json = `${JSON.stringify(result, null, 2)}\n`;
        const outPath = getStringFlag(flags, "o", "output");
        if (outPath) {
          const abs = writeFileEnsureDir(outPath, json);
          io.stdout(
            `Wrote ${result.zoomClips.length} zoom clips & ${result.keystrokes.length} keystrokes to ${abs}\n`,
          );
        } else {
          io.stdout(json);
        }
        return 0;
      }

      case "silence-cut": {
        const wavPath = positional[1];
        if (!wavPath) {
          io.stderr("Usage: screenforge silence-cut <audio.wav> [-o <out.json>]\n");
          return 1;
        }
        const bytes = readFileSync(resolve(wavPath));
        const result = detectSilenceFromWav(bytes, {
          thresholdDb: getNumberFlag(flags, "threshold"),
          minSilenceMs: getNumberFlag(flags, "min-silence"),
          paddingMs: getNumberFlag(flags, "padding"),
        });
        const json = `${JSON.stringify(result, null, 2)}\n`;
        const outPath = getStringFlag(flags, "o", "output");
        if (outPath) {
          const abs = writeFileEnsureDir(outPath, json);
          io.stdout(
            `Detected ${result.silenceRegions.length} silence regions (saved ${(result.report.savedMs / 1000).toFixed(2)}s / ${result.report.savedPct}%) -> ${abs}\n`,
          );
        } else {
          io.stdout(json);
        }
        return 0;
      }

      case "export-fcpxml": {
        const projectPath = positional[1];
        if (!projectPath) {
          io.stderr("Usage: screenforge export-fcpxml <project.sforge.json> [-o <out.fcpxml>]\n");
          return 1;
        }
        const project = loadProjectFile(projectPath);
        const xml = exportFcpxml(project, { fps: getNumberFlag(flags, "fps") });
        const outPath = getStringFlag(flags, "o", "output");
        if (outPath) {
          const abs = writeFileEnsureDir(outPath, xml);
          io.stdout(`Exported FCPXML v1.10 -> ${abs}\n`);
        } else {
          io.stdout(xml);
        }
        return 0;
      }

      case "export-manifest": {
        const projectPath = positional[1];
        if (!projectPath) {
          io.stderr("Usage: screenforge export-manifest <project.sforge.json> [-o <shot-manifest.json>]\n");
          return 1;
        }
        const project = loadProjectFile(projectPath);
        const manifest = exportShotManifest(project);
        const json = `${JSON.stringify(manifest, null, 2)}\n`;
        const outPath = getStringFlag(flags, "o", "output");
        if (outPath) {
          const abs = writeFileEnsureDir(outPath, json);
          io.stdout(`Exported shot-manifest v1.0 -> ${abs}\n`);
        } else {
          io.stdout(json);
        }
        return 0;
      }

      case "export-cutstudio": {
        const projectPath = positional[1];
        if (!projectPath) {
          io.stderr("Usage: screenforge export-cutstudio <project.sforge.json> [-o <out.cutstudio.overlay.v1.json>] [--fps 60]\n");
          return 1;
        }
        const project = loadProjectFile(projectPath);
        const overlay = exportCutStudioOverlay(project, {
          fps: getNumberFlag(flags, "fps"),
          trackId: getStringFlag(flags, "track-id"),
        });
        const json = `${JSON.stringify(overlay, null, 2)}\n`;
        const outPath = getStringFlag(flags, "o", "output");
        if (outPath) {
          const abs = writeFileEnsureDir(outPath, json);
          io.stdout(
            `Exported cutstudio.overlay.v1 (${overlay.v2Clips.length} V2 clips, ${overlay.clickFocusPoints.length} focus points, ${overlay.keystrokeHudEvents.length} HUD events) -> ${abs}\n`,
          );
        } else {
          io.stdout(json);
        }
        return 0;
      }

      case "render": {
        const projectPath = positional[1];
        const outPath = getStringFlag(flags, "o", "output");
        if (!projectPath || !outPath) {
          io.stderr(
            "Usage: screenforge render <project.sforge.json> -o <out.mp4|out.gif|out.webm> [--res 1080p|4k|webm|gif] [--fps 30|60]\n",
          );
          return 1;
        }
        let project = loadProjectFile(projectPath);
        const presPatch = extractPresentationPatch(flags);
        if (presPatch) {
          project = applyStudioPresentation(project, presPatch);
        }
        const resFlag = (getStringFlag(flags, "res", "preset") ?? "1080p").toLowerCase();
        const preset: RenderPreset =
          resFlag === "4k" || resFlag === "webm" || resFlag === "gif" ? resFlag : "1080p";
        const fps = getNumberFlag(flags, "fps");
        const inputVideoPath = getStringFlag(flags, "input", "i");
        const dryRun = Boolean(flags["dry-run"]);
        const useSyntheticInput = Boolean(flags.synthetic) ? true : undefined;

        const result = await renderProjectWithFfmpeg(project, {
          ...renderSettings(flags.encoder, flags["audio-mastering"]),
          preset,
          fps,
          inputVideoPath,
          outputPath: outPath,
          dryRun,
          useSyntheticInput,
        });

        if (flags.json) {
          io.stdout(`${JSON.stringify(result, null, 2)}\n`);
        } else if (dryRun) {
          io.stdout(`${JSON.stringify(result.plan, null, 2)}\n`);
        } else {
          io.stdout(
            `Rendered ${preset} (${result.plan.width}x${result.plan.height} @ ${result.plan.fps}fps, ${result.encoder}${result.encoderFallback ? ` fallback: ${result.encoderFallback}` : ""}, audio: ${result.audioMastering}) -> ${result.outputPath} (${result.bytesWritten} bytes in ${result.elapsedMs}ms)\n`,
          );
        }
        return 0;
      }

      case "studio": {
        const port = getNumberFlag(flags, "port", "p") ?? 4190;
        const host = getStringFlag(flags, "host") ?? "127.0.0.1";
        const dbPath = getStringFlag(flags, "db") ?? ".screenforge/projects.sqlite";
        const staticDir = getStringFlag(flags, "static");
        const handle = await startStudioServer({ port, host, dbPath, staticDir });
        io.stdout(
          `ScreenForge Studio v${SCREENFORGE_VERSION} listening on ${handle.baseUrl} (SQLite: ${handle.store.path})\n`,
        );

        await new Promise<void>((resolveStop) => {
          const shutdown = () => {
            void handle.close().finally(() => resolveStop());
          };
          process.once("SIGINT", shutdown);
          process.once("SIGTERM", shutdown);
        });
        return 0;
      }

      case "mcp": {
        startMcpStdioServer();
        await new Promise<void>((resolveEnd) => {
          process.stdin.once("end", resolveEnd);
          process.stdin.once("close", resolveEnd);
        });
        return 0;
      }

      default:
        io.stderr(`Unknown command: '${cmd}'. Run 'screenforge --help' for usage.\n`);
        return 1;
    }
  } catch (err) {
    io.stderr(`Error: ${(err as Error).message}\n`);
    return 1;
  }
}

function isDirectCliInvocation(): boolean {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(argv1);
  } catch {
    return false;
  }
}

if (isDirectCliInvocation()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
