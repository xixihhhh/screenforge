import {
  type CursorEvent,
  type KeystrokeClip,
  type KeystrokePosition,
  type ModifierKey,
  type ScreenForgeProject,
  type ZoomClip,
  clamp,
  defaultKeystrokeHudConfig,
  normalizeProject,
} from "../types/project.js";
import { safeCursorEvents } from "../engine/cursor-privacy.js";
import { formatShortcutTokens, generateKeystrokeClips, parseShortcutString } from "../engine/auto-zoom.js";
import type { PageTelemetry } from "./page-recorder.js";

export interface PageKeystrokeEvent {
  tMs: number;
  keys: string[];
  durationMs?: number;
  position?: KeystrokePosition;
}

export interface TelemetryImportOptions {
  keystrokePosition?: KeystrokePosition;
  keystrokeDisplayMs?: number;
}

export interface ParsedPageTelemetry extends PageTelemetry {
  keystrokes?: PageKeystrokeEvent[];
}

const VALID_POSITIONS = new Set<KeystrokePosition>([
  "bottom-left",
  "bottom-center",
  "bottom-right",
  "top-center",
]);

function parseExplicitKeystroke(item: unknown, durationMs: number): PageKeystrokeEvent | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as Record<string, unknown>;
  if (!Number.isSafeInteger(obj.tMs)) return null;
  const tMs = obj.tMs as number;
  if (tMs < 0 || tMs > durationMs || obj.origin === "recorder" || obj.target === "capture-controls") return null;

  let tokens: string[] | null = null;
  if (Array.isArray(obj.keys) && obj.keys.length > 0 && obj.keys.length <= 5) {
    tokens = parseShortcutString(obj.keys.map(String).join("+"));
  } else if (typeof obj.shortcut === "string") {
    tokens = parseShortcutString(obj.shortcut);
  } else if (typeof obj.key === "string") {
    const mods = Array.isArray(obj.modifiers)
      ? obj.modifiers.filter(
          (m): m is ModifierKey => m === "Meta" || m === "Ctrl" || m === "Alt" || m === "Shift",
        )
      : [];
    const candidate = mods.length > 0 ? [...mods, obj.key].join("+") : obj.key;
    tokens = parseShortcutString(candidate) ?? (mods.length > 0 ? formatShortcutTokens(obj.key, mods) : null);
    // Re-validate through strict whitelist so arbitrary strings can never pass.
    if (tokens && !parseShortcutString(tokens.join("+"))) tokens = null;
  }
  if (!tokens || tokens.length === 0) return null;

  const entry: PageKeystrokeEvent = { tMs, keys: tokens };
  if (typeof obj.durationMs === "number" && Number.isFinite(obj.durationMs)) {
    entry.durationMs = Math.round(clamp(obj.durationMs, 450, 4000));
  }
  if (typeof obj.position === "string" && VALID_POSITIONS.has(obj.position as KeystrokePosition)) {
    entry.position = obj.position as KeystrokePosition;
  }
  return entry;
}

/** Whitelist the standalone recorder format again at the import boundary.
 * A file from outside the page cannot smuggle text in a label or metadata. */
export function parsePageTelemetry(raw: unknown): ParsedPageTelemetry {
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
  const explicitKeystrokes: PageKeystrokeEvent[] = [];
  if (Array.isArray(value.keystrokes) && value.keystrokes.length <= 10000) {
    for (const item of value.keystrokes) {
      const parsed = parseExplicitKeystroke(item, value.durationMs);
      if (parsed) explicitKeystrokes.push(parsed);
    }
  }
  return {
    format: "sforge-telemetry",
    version: "1.0",
    sourceWidth: value.sourceWidth,
    sourceHeight: value.sourceHeight,
    durationMs: value.durationMs,
    events: events.sort((a, b) => a.tMs - b.tMs),
    ...(explicitKeystrokes.length > 0
      ? { keystrokes: explicitKeystrokes.sort((a, b) => a.tMs - b.tMs) }
      : {}),
  };
}

/** Clicks drive focus, wheel positions and shortcut keys never move a lens.
 * Keep nearby clicks distinct. Split their shared hold at the time midpoint. */
export function telemetryEdits(
  raw: unknown,
  sourceDurationMs?: number,
  offsetMs = 0,
  options: TelemetryImportOptions = {},
) {
  const input = parsePageTelemetry(raw);
  if (!Number.isSafeInteger(offsetMs)) throw new Error("Use an integer offset in milliseconds.");
  const durationMs = sourceDurationMs ?? input.durationMs;
  const events = input.events.map(event => ({ ...event, tMs: event.tMs + offsetMs }))
    .filter(event => event.tMs >= 0 && event.tMs < durationMs);
  const cursorTrack = {
    format: input.format,
    version: input.version,
    sourceWidth: input.sourceWidth,
    sourceHeight: input.sourceHeight,
    durationMs,
    events,
  };
  const clicks = events.filter(event => event.kind === "click")
    .filter((event, i, all) => event.tMs !== all[i + 1]?.tMs);
  const zoomClips: ZoomClip[] = clicks.map((event, i) => {
    const prev = clicks[i - 1], next = clicks[i + 1];
    const startMs = Math.max(0, event.tMs - 320, prev ? Math.ceil((prev.tMs + event.tMs) / 2) : 0);
    const endMs = Math.min(durationMs, event.tMs + 1400, next ? Math.ceil((next.tMs + event.tMs) / 2) : durationMs);
    return { id: `click-${i + 1}`, startMs, endMs, focusX: event.x!, focusY: event.y!, scale: 1.85,
      followCursor: false, springPreset: "smooth", label: `Click ${i + 1}` };
  });

  const defaultPos = options.keystrokePosition ?? "bottom-center";
  const defaultDisplayMs = Math.round(clamp(options.keystrokeDisplayMs ?? 1250, 450, 4000));
  const generated = generateKeystrokeClips(cursorTrack, {
    keystrokePosition: defaultPos,
    keystrokeDisplayMs: defaultDisplayMs,
  });

  // Merge optional explicit whitelisted keystrokes (e.g., ⌘K, ⇧⌘P, Enter) with smooth non-overlapping windows
  const explicit = (input.keystrokes ?? [])
    .map((entry) => ({ ...entry, tMs: entry.tMs + offsetMs }))
    .filter((entry) => entry.tMs >= 0 && entry.tMs < durationMs);
  const combinedRaw: KeystrokeClip[] = [
    ...generated,
    ...explicit.map((entry, idx) => {
      const startMs = clamp(Math.round(entry.tMs), 0, Math.max(0, durationMs - 200));
      const span = entry.durationMs ?? defaultDisplayMs;
      const endMs = clamp(startMs + span, startMs + 200, durationMs);
      return {
        id: `tkey-${idx + 1}`,
        startMs,
        endMs,
        keys: entry.keys,
        label: entry.keys.join(" "),
        position: options.keystrokePosition ?? entry.position ?? defaultPos,
        variant: "shortcut" as const,
      };
    }),
  ].sort((a, b) => a.startMs - b.startMs);

  const keystrokes: KeystrokeClip[] = [];
  for (const clip of combinedRaw) {
    const prev = keystrokes[keystrokes.length - 1];
    if (prev && clip.startMs < prev.endMs) {
      if (clip.startMs - prev.startMs <= 160 && prev.keys.join("") === clip.keys.join("")) {
        prev.endMs = Math.max(prev.endMs, clip.endMs);
        continue;
      }
      prev.endMs = Math.max(prev.startMs + 200, clip.startMs - 40);
    }
    keystrokes.push({ ...clip, id: `key-${keystrokes.length + 1}` });
  }

  return { cursorTrack, zoomClips, keystrokes };
}

export function importPageTelemetry(
  project: ScreenForgeProject,
  raw: unknown,
  offsetMs = 0,
  options: TelemetryImportOptions = {},
) {
  const hud = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();
  const edit = telemetryEdits(raw, project.source.durationMs, offsetMs, {
    keystrokePosition: options.keystrokePosition ?? hud.position,
    keystrokeDisplayMs: options.keystrokeDisplayMs ?? hud.displayMs,
  });
  if (!edit.cursorTrack.events.length && !edit.keystrokes.length) {
    throw new Error("No recorded events overlap the source video.");
  }
  return normalizeProject({ ...project, ...edit, updatedAt: new Date().toISOString() });
}
