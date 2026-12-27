import { type CursorEvent, type ScreenForgeProject, type ZoomClip, normalizeProject } from "../types/project.js";
import { safeCursorEvents } from "../engine/cursor-privacy.js";
import { generateKeystrokeClips } from "../engine/auto-zoom.js";
import type { PageTelemetry } from "./page-recorder.js";

/** Whitelist the standalone recorder format again at the import boundary.
 * A file from outside the page cannot smuggle text in a label or metadata. */
export function parsePageTelemetry(raw: unknown): PageTelemetry {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!value || value.format !== "sforge-telemetry" || value.version !== "1.0" ||
      !Array.isArray(value.events) || value.events.length > 50000 ||
      ![value.sourceWidth, value.sourceHeight, value.durationMs].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Choose a valid .sforge-telemetry.json recording.");
  }
  const events: CursorEvent[] = [];
  for (const item of value.events) {
    if (!item || !Number.isSafeInteger(item.tMs)) continue;
    const tMs = item.tMs;
    if (tMs < 0 || tMs > value.durationMs || item.origin === "recorder" || item.target === "capture-controls") continue;
    if (item.kind === "keydown") {
      const [shortcut] = safeCursorEvents([{ kind: "keydown", key: item.key, tMs, modifiers: item.modifiers }]);
      if (shortcut) events.push(shortcut);
      continue;
    }
    const { x, y, deltaX, deltaY } = item;
    if (![x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) continue;
    if (item.kind === "click") events.push({ kind: "click", x, y, tMs, button: "left" });
    if (item.kind === "scroll" && Number.isFinite(deltaX) && Number.isFinite(deltaY)) {
      events.push({ kind: "scroll", x, y, tMs, deltaX, deltaY });
    }
  }
  return { format: "sforge-telemetry", version: "1.0", sourceWidth: value.sourceWidth,
    sourceHeight: value.sourceHeight, durationMs: value.durationMs, events: events.sort((a, b) => a.tMs - b.tMs) };
}

/** Clicks drive focus, wheel positions and shortcut keys never move a lens.
 * Keep nearby clicks distinct. Split their shared hold at the time midpoint. */
export function telemetryEdits(raw: unknown, sourceDurationMs?: number, offsetMs = 0) {
  const input = parsePageTelemetry(raw);
  if (!Number.isSafeInteger(offsetMs)) throw new Error("Use an integer offset in milliseconds.");
  const durationMs = sourceDurationMs ?? input.durationMs;
  const events = input.events.map(event => ({ ...event, tMs: event.tMs + offsetMs }))
    .filter(event => event.tMs >= 0 && event.tMs < durationMs);
  const cursorTrack = { ...input, durationMs, events };
  const clicks = events.filter(event => event.kind === "click")
    .filter((event, i, all) => event.tMs !== all[i + 1]?.tMs);
  const zoomClips: ZoomClip[] = clicks.map((event, i) => {
    const prev = clicks[i - 1], next = clicks[i + 1];
    const startMs = Math.max(0, event.tMs - 320, prev ? Math.ceil((prev.tMs + event.tMs) / 2) : 0);
    const endMs = Math.min(durationMs, event.tMs + 1400, next ? Math.ceil((next.tMs + event.tMs) / 2) : durationMs);
    return { id: `click-${i + 1}`, startMs, endMs, focusX: event.x!, focusY: event.y!, scale: 1.85,
      followCursor: false, springPreset: "smooth", label: `Click ${i + 1}` };
  });
  return { cursorTrack, zoomClips, keystrokes: generateKeystrokeClips(cursorTrack) };
}

export function importPageTelemetry(project: ScreenForgeProject, raw: unknown, offsetMs = 0) {
  const edit = telemetryEdits(raw, project.source.durationMs, offsetMs);
  if (!edit.cursorTrack.events.length) throw new Error("No recorded events overlap the source video.");
  return normalizeProject({ ...project, ...edit, updatedAt: new Date().toISOString() });
}
