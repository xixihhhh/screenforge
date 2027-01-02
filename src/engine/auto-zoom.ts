/**
 * Deterministic Auto-Zoom Hotspot Clustering & Keystroke HUD Synthesizer.
 *
 * Parses raw `.cursor-track.json` (`move`, `click`, `scroll`, `keydown`),
 * clusters click/typing/dwell hotspots into non-overlapping editable `ZoomClip[]`
 * with smart lead-in/hold/ease-out buffers, and synthesizes grouped
 * Keystroke HUD Badges (`⌘K`, `⇧⌘P`, `⌘↵`).
 *
 * 100% browser-safe — zero Node imports.
 */
import { isShortcutKey, safeCursorEvents } from "./cursor-privacy.js";
import {
  type CursorEvent,
  type CursorTrack,
  DEFAULT_SPOTLIGHT_RADIUS,
  DEFAULT_SPOTLIGHT_STRENGTH,
  type KeystrokeClip,
  type KeystrokePosition,
  MAX_SPOTLIGHT_RADIUS,
  MIN_SPOTLIGHT_RADIUS,
  type ModifierKey,
  type ScreenForgeProject,
  type SpringPreset,
  type ZoomClip,
  clamp,
  resolveSpotlightConfig,
} from "../types/project.js";

export interface AutoZoomOptions {
  /** Temporal window for grouping nearby interactions into one zoom beat (ms) */
  clusterWindowMs?: number;
  /** Normalized spatial radius [0..1] for merging interactions into same hotspot */
  clusterRadius?: number;
  /** Lead-in anticipation buffer before hotspot start (ms) */
  leadInMs?: number;
  /** Minimum hold after last hotspot event (ms) */
  holdMs?: number;
  /** Ease-out tail buffer (ms) */
  easeOutMs?: number;
  /** Minimum gap between distinct zoom clips; smaller gaps merge cleanly (ms) */
  mergeGapMs?: number;
  /** Minimum zoom magnification (1.1..3.5) */
  minScale?: number;
  /** Maximum zoom magnification (1.1..3.5) */
  maxScale?: number;
  /** Default spring physics preset */
  springPreset?: SpringPreset;
  /** Dwell duration threshold to detect deliberate inspection (ms) */
  dwellMinMs?: number;
  /** Dwell spatial radius threshold */
  dwellRadius?: number;
  /** Keystroke badge screen placement */
  keystrokePosition?: KeystrokePosition;
  /** Minimum display duration for a keystroke HUD pill (ms) */
  keystrokeDisplayMs?: number;
  /** Optional Smart Click Spotlight toggle override */
  spotlightEnabled?: boolean;
  /** Optional Smart Click Spotlight dimming strength in [0, 1] */
  spotlightStrength?: number;
  /** Optional Smart Click Spotlight highlight radius fraction in [0.08, 0.55] */
  spotlightRadius?: number;
  /** @deprecated Plain typing is always excluded from telemetry and HUD clips. */
  includePlainTyping?: boolean;
}

export interface SpotlightBeat {
  id: string;
  timeMs: number;
  startMs: number;
  endMs: number;
  focusX: number;
  focusY: number;
  zoomClipId: string | null;
  scale: number;
  springPreset: SpringPreset;
  strength: number;
  radius: number;
  trigger: "click" | "zoom";
  label: string;
}

export interface DetectedHotspot {
  id: string;
  startMs: number;
  endMs: number;
  focusX: number;
  focusY: number;
  eventCount: number;
  clicks: number;
  keystrokes: number;
  dwells: number;
  intensity: number;
  label: string;
  clickTimesMs?: number[];
}

export interface AutoZoomResult {
  zoomClips: ZoomClip[];
  keystrokes: KeystrokeClip[];
  hotspots: DetectedHotspot[];
  spotlightBeats: SpotlightBeat[];
}

interface RawSignal {
  tMs: number;
  x: number;
  y: number;
  weight: number;
  kind: "click" | "keydown" | "dwell";
  label?: string;
}

const MODIFIER_ORDER: ModifierKey[] = ["Ctrl", "Alt", "Shift", "Meta"];

const MODIFIER_SYMBOL: Record<ModifierKey, string> = {
  Meta: "⌘",
  Shift: "⇧",
  Alt: "⌥",
  Ctrl: "⌃",
};

export function formatKeySymbol(key: string): string {
  switch (key) {
    case "Meta":
      return "⌘";
    case "Shift":
      return "⇧";
    case "Alt":
      return "⌥";
    case "Ctrl":
    case "Control":
      return "⌃";
    case "Enter":
    case "Return":
      return "↵";
    case "Escape":
    case "Esc":
      return "Esc";
    case "Tab":
      return "⇥";
    case "Backspace":
      return "⌫";
    case "Delete":
      return "⌦";
    case "Space":
    case " ":
      return "Space";
    case "ArrowUp":
      return "↑";
    case "ArrowDown":
      return "↓";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    default:
      return key.length === 1 ? key.toUpperCase() : key;
  }
}

export function formatShortcutTokens(key: string, modifiers: readonly ModifierKey[] = []): string[] {
  const uniqueMods = MODIFIER_ORDER.filter((m) => modifiers.includes(m));
  const tokens = uniqueMods.map((m) => MODIFIER_SYMBOL[m]);
  const keySym = formatKeySymbol(key);
  if (keySym && !tokens.includes(keySym)) {
    tokens.push(keySym);
  }
  return tokens;
}

const NAMED_ACTION_KEYS: Record<string, string> = {
  enter: "Enter",
  return: "Enter",
  "↵": "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  "⇥": "Tab",
  space: "Space",
  backspace: "Backspace",
  "⌫": "Backspace",
  delete: "Delete",
  "⌦": "Delete",
  arrowup: "ArrowUp",
  up: "ArrowUp",
  "↑": "ArrowUp",
  arrowdown: "ArrowDown",
  down: "ArrowDown",
  "↓": "ArrowDown",
  arrowleft: "ArrowLeft",
  left: "ArrowLeft",
  "←": "ArrowLeft",
  arrowright: "ArrowRight",
  right: "ArrowRight",
  "→": "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};

const MODIFIER_TOKEN_ALIASES: Record<string, ModifierKey> = {
  "⌘": "Meta",
  cmd: "Meta",
  command: "Meta",
  meta: "Meta",
  super: "Meta",
  "⇧": "Shift",
  shift: "Shift",
  "⌥": "Alt",
  alt: "Alt",
  option: "Alt",
  opt: "Alt",
  "⌃": "Ctrl",
  ctrl: "Ctrl",
  control: "Ctrl",
};

/**
 * Strictly parses a shortcut chord or named action key string (e.g. `⌘K`, `⇧⌘P`,
 * `Ctrl+Shift+P`, `Enter`) into canonical HUD keycap tokens. Rejects ordinary text.
 */
export function parseShortcutString(raw: unknown): string[] | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32) return null;

  const mods: ModifierKey[] = [];
  let rest = trimmed;
  // Support compact glyph chords like "⌘K", "⇧⌘P", "⌃⌥↵"
  if (/^[⌘⇧⌥⌃]+/.test(rest) && !/[+\s]/.test(rest)) {
    const chars = [...rest];
    let i = 0;
    while (i < chars.length && MODIFIER_TOKEN_ALIASES[chars[i]!]) {
      const m = MODIFIER_TOKEN_ALIASES[chars[i]!]!;
      if (!mods.includes(m)) mods.push(m);
      i++;
    }
    rest = chars.slice(i).join("");
  } else {
    const parts = rest.split(/[\s+]+/).filter(Boolean);
    if (parts.length > 5) return null;
    const keyParts: string[] = [];
    for (const part of parts) {
      const mod = MODIFIER_TOKEN_ALIASES[part.toLowerCase()];
      if (mod) {
        if (!mods.includes(mod)) mods.push(mod);
      } else {
        keyParts.push(part);
      }
    }
    if (keyParts.length !== 1) return null;
    rest = keyParts[0]!;
  }

  const lower = rest.toLowerCase();
  const named = NAMED_ACTION_KEYS[lower] ?? (/^f(?:[1-9]|1[0-9]|2[0-4])$/i.test(rest) ? rest.toUpperCase() : null);
  if (named) {
    return formatShortcutTokens(named, mods);
  }
  if (/^[a-zA-Z0-9]$/.test(rest)) {
    const hasCmdOrCtrl = mods.includes("Meta") || (mods.includes("Ctrl") && !mods.includes("Alt"));
    if (!hasCmdOrCtrl) return null;
    return formatShortcutTokens(rest.toLowerCase(), mods);
  }
  return null;
}

/**
 * Validates and normalizes raw `.cursor-track.json` input (string or object).
 */
export function parseCursorTrack(raw: unknown): CursorTrack {
  const parsed = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid cursor track: expected JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  const rawEvents = Array.isArray(obj.events) ? obj.events : [];

  const events = safeCursorEvents(rawEvents, typeof obj.durationMs === "number" && obj.durationMs > 0 ? obj.durationMs : Infinity);
  const maxT = events.at(-1)?.tMs ?? 0;

  const sourceWidth =
    typeof obj.sourceWidth === "number" && obj.sourceWidth > 0 ? Math.round(obj.sourceWidth) : 1920;
  const sourceHeight =
    typeof obj.sourceHeight === "number" && obj.sourceHeight > 0 ? Math.round(obj.sourceHeight) : 1080;
  const durationMs =
    typeof obj.durationMs === "number" && obj.durationMs > 0
      ? Math.round(obj.durationMs)
      : Math.max(1000, Math.round(maxT + 500));

  return {
    version: "1.0",
    sourceWidth,
    sourceHeight,
    durationMs,
    events,
  };
}

function resolveCursorAtEvent(events: readonly CursorEvent[], index: number): { x: number; y: number } {
  const cur = events[index];
  if (cur && typeof cur.x === "number" && typeof cur.y === "number") {
    return { x: cur.x, y: cur.y };
  }
  for (let i = index - 1; i >= 0; i--) {
    const prev = events[i]!;
    if (typeof prev.x === "number" && typeof prev.y === "number") {
      return { x: prev.x, y: prev.y };
    }
  }
  for (let i = index + 1; i < events.length; i++) {
    const next = events[i]!;
    if (typeof next.x === "number" && typeof next.y === "number") {
      return { x: next.x, y: next.y };
    }
  }
  return { x: 0.5, y: 0.5 };
}

function extractInteractionSignals(
  track: CursorTrack,
  dwellMinMs: number,
  dwellRadius: number,
): RawSignal[] {
  const signals: RawSignal[] = [];
  const events = safeCursorEvents(track.events, track.durationMs);

  // 1. Explicit clicks & shortcut keydowns
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.kind === "click") {
      const pos = resolveCursorAtEvent(events, i);
      signals.push({
        tMs: ev.tMs,
        x: pos.x,
        y: pos.y,
        weight: 1.0,
        kind: "click",
        label: ev.label,
      });
    } else if (ev.kind === "keydown") {
      if (isShortcutKey(ev.key, ev.modifiers)) {
        const pos = resolveCursorAtEvent(events, i);
        signals.push({
          tMs: ev.tMs,
          x: pos.x,
          y: pos.y,
          weight: 0.85,
          kind: "keydown",
          label: ev.label,
        });
      }
    }
  }

  // 2. Deliberate pointer dwell hotspots (cursor moves to a region and lingers >= dwellMinMs)
  const moves = events.filter(
    (e): e is CursorEvent & { x: number; y: number } =>
      e.kind === "move" && typeof e.x === "number" && typeof e.y === "number",
  );
  if (moves.length >= 2) {
    let anchor = moves[0]!;
    let movedSinceLastDwell = false;
    let dwellStartMs = anchor.tMs;
    for (let i = 1; i < moves.length; i++) {
      const m = moves[i]!;
      const dist = Math.hypot(m.x - anchor.x, m.y - anchor.y);
      if (dist > dwellRadius) {
        const dwellDur = moves[i - 1]!.tMs - dwellStartMs;
        if (movedSinceLastDwell && dwellDur >= dwellMinMs) {
          signals.push({
            tMs: dwellStartMs + dwellDur * 0.5,
            x: anchor.x,
            y: anchor.y,
            weight: 0.65,
            kind: "dwell",
            label: "Focus Dwell",
          });
        }
        anchor = m;
        dwellStartMs = m.tMs;
        movedSinceLastDwell = true;
      }
    }
  }

  signals.sort((a, b) => a.tMs - b.tMs);
  return signals;
}

/**
 * Synthesizes crisp grouped Keystroke HUD pills (`⌘K`, `⇧⌘P`, `⌘↵`) from raw telemetry.
 */
export function generateKeystrokeClips(
  track: CursorTrack,
  options: Pick<AutoZoomOptions, "keystrokePosition" | "keystrokeDisplayMs" | "includePlainTyping"> = {},
): KeystrokeClip[] {
  const position = options.keystrokePosition ?? "bottom-center";
  const displayMs = clamp(options.keystrokeDisplayMs ?? 1250, 450, 3000);
  const maxMs = Math.max(500, track.durationMs);

  const clips: KeystrokeClip[] = [];
  for (const ev of safeCursorEvents(track.events, track.durationMs)) {
    if (ev.kind !== "keydown" || !ev.key) continue;
    const mods = ev.modifiers ?? [];

    const tokens = formatShortcutTokens(ev.key, mods);
    if (tokens.length === 0) continue;

    const startMs = clamp(Math.round(ev.tMs), 0, maxMs - 200);
    const endMs = clamp(startMs + displayMs, startMs + 200, maxMs);

    // Avoid visual clutter: if previous badge overlaps closely, trim previous cleanly
    const prev = clips[clips.length - 1];
    if (prev && startMs < prev.endMs) {
      if (startMs - prev.startMs <= 160 && prev.keys.join("") === tokens.join("")) {
        // Deduplicate key-repeat bounce
        prev.endMs = Math.max(prev.endMs, endMs);
        continue;
      }
      prev.endMs = Math.max(prev.startMs + 220, startMs - 40);
    }

    clips.push({
      id: `key-${clips.length + 1}`,
      startMs,
      endMs,
      keys: tokens,
      label: tokens.join(" "),
      position,
      variant: "shortcut",
    });
  }

  return clips;
}

/**
 * Deterministic Auto-Zoom generator: clusters interaction hotspots into non-overlapping
 * editable `ZoomClip[]` and synthesizes grouped `KeystrokeClip[]` HUD badges.
 */
export function generateAutoZoom(
  track: CursorTrack,
  options: AutoZoomOptions = {},
): AutoZoomResult {
  const clusterWindowMs = options.clusterWindowMs ?? 1600;
  const clusterRadius = options.clusterRadius ?? 0.22;
  const leadInMs = options.leadInMs ?? 320;
  const holdMs = options.holdMs ?? 950;
  const easeOutMs = options.easeOutMs ?? 450;
  const mergeGapMs = options.mergeGapMs ?? 420;
  const minScale = clamp(options.minScale ?? 1.55, 1.1, 3.5);
  const maxScale = clamp(options.maxScale ?? 2.35, minScale, 3.5);
  const springPreset: SpringPreset = options.springPreset ?? "smooth";
  const dwellMinMs = options.dwellMinMs ?? 550;
  const dwellRadius = options.dwellRadius ?? 0.04;

  const durationMs = Math.max(500, track.durationMs);
  const signals = extractInteractionSignals(track, dwellMinMs, dwellRadius);

  // Cluster chronologically + spatially
  interface ClusterAcc {
    startMs: number;
    endMs: number;
    sumWX: number;
    sumWY: number;
    sumW: number;
    clicks: number;
    keystrokes: number;
    dwells: number;
    labels: string[];
    clickTimesMs: number[];
  }

  const clusters: ClusterAcc[] = [];
  for (const sig of signals) {
    const prev = clusters[clusters.length - 1];
    if (prev) {
      const prevCx = prev.sumWX / prev.sumW;
      const prevCy = prev.sumWY / prev.sumW;
      const dt = sig.tMs - prev.endMs;
      const dist = Math.hypot(sig.x - prevCx, sig.y - prevCy);
      if (dt <= clusterWindowMs && dist <= clusterRadius) {
        prev.endMs = Math.max(prev.endMs, sig.tMs);
        prev.sumWX += sig.x * sig.weight;
        prev.sumWY += sig.y * sig.weight;
        prev.sumW += sig.weight;
        if (sig.kind === "click") {
          prev.clicks += 1;
          prev.clickTimesMs.push(Math.round(sig.tMs));
        }
        if (sig.kind === "keydown") prev.keystrokes += 1;
        if (sig.kind === "dwell") prev.dwells += 1;
        if (sig.label && !prev.labels.includes(sig.label)) prev.labels.push(sig.label);
        continue;
      }
    }
    clusters.push({
      startMs: sig.tMs,
      endMs: sig.tMs,
      sumWX: sig.x * sig.weight,
      sumWY: sig.y * sig.weight,
      sumW: sig.weight,
      clicks: sig.kind === "click" ? 1 : 0,
      keystrokes: sig.kind === "keydown" ? 1 : 0,
      dwells: sig.kind === "dwell" ? 1 : 0,
      labels: sig.label ? [sig.label] : [],
      clickTimesMs: sig.kind === "click" ? [Math.round(sig.tMs)] : [],
    });
  }

  const hotspots: DetectedHotspot[] = clusters.map((c, idx) => {
    const count = c.clicks + c.keystrokes + c.dwells;
    return {
      id: `hotspot-${idx + 1}`,
      startMs: Math.round(c.startMs),
      endMs: Math.round(c.endMs),
      focusX: Math.round(clamp(c.sumWX / c.sumW, 0, 1) * 10000) / 10000,
      focusY: Math.round(clamp(c.sumWY / c.sumW, 0, 1) * 10000) / 10000,
      eventCount: count,
      clicks: c.clicks,
      keystrokes: c.keystrokes,
      dwells: c.dwells,
      intensity: Math.round(c.sumW * 100) / 100,
      label: c.labels[0] ?? (c.clicks > 0 ? `Click Focus #${idx + 1}` : `Focus #${idx + 1}`),
      ...(c.clickTimesMs.length > 0 ? { clickTimesMs: c.clickTimesMs } : {}),
    };
  });

  // Convert hotspots to ZoomClips with anticipation lead-in + hold + ease-out
  const rawZoomClips: ZoomClip[] = hotspots.map((h, idx) => {
    const startMs = clamp(Math.round(h.startMs - leadInMs), 0, durationMs - 250);
    const endMs = clamp(Math.round(h.endMs + holdMs + easeOutMs), startMs + 450, durationMs);
    // Adaptive magnification based on interaction density
    const densityFactor = clamp((h.intensity - 0.65) / 2.2, 0, 1);
    const scale = Math.round((minScale + (maxScale - minScale) * densityFactor) * 100) / 100;
    const preset: SpringPreset =
      options.springPreset ?? (h.keystrokes > 0 && h.clicks > 0 ? "snappy" : springPreset);

    return {
      id: `zoom-${idx + 1}`,
      startMs,
      endMs,
      scale: clamp(scale, 1.1, 3.5),
      focusX: h.focusX,
      focusY: h.focusY,
      followCursor: true,
      springPreset: preset,
      label: h.label,
    };
  });

  // Enforce strictly non-overlapping clips (merge tiny gaps, keep clean separation)
  const zoomClips: ZoomClip[] = [];
  for (const clip of rawZoomClips) {
    const prev = zoomClips[zoomClips.length - 1];
    if (prev && clip.startMs <= prev.endMs + mergeGapMs) {
      const dist = Math.hypot(clip.focusX - prev.focusX, clip.focusY - prev.focusY);
      if (dist <= clusterRadius * 1.4) {
        // Merge spatially cohesive adjacent beat
        prev.endMs = Math.max(prev.endMs, clip.endMs);
        prev.scale = Math.max(prev.scale, clip.scale);
        prev.focusX = Math.round(((prev.focusX + clip.focusX) / 2) * 10000) / 10000;
        prev.focusY = Math.round(((prev.focusY + clip.focusY) / 2) * 10000) / 10000;
      } else {
        // Distinct region: split neatly with a 60ms boundary so clips never overlap
        const boundary = Math.round((prev.endMs + clip.startMs) / 2);
        prev.endMs = Math.max(prev.startMs + 250, Math.min(prev.endMs, boundary - 30));
        clip.startMs = Math.max(prev.endMs + 40, clip.startMs);
        if (clip.endMs > clip.startMs + 200) {
          zoomClips.push({ ...clip, id: `zoom-${zoomClips.length + 1}` });
        }
      }
    } else {
      zoomClips.push({ ...clip, id: `zoom-${zoomClips.length + 1}` });
    }
  }

  const keystrokes = generateKeystrokeClips(track, options);
  const spotlightBeats = extractSpotlightBeats(track, zoomClips, {
    enabled: options.spotlightEnabled ?? true,
    strength: options.spotlightStrength ?? DEFAULT_SPOTLIGHT_STRENGTH,
    radius: options.spotlightRadius ?? DEFAULT_SPOTLIGHT_RADIUS,
  });
  return { zoomClips, keystrokes, hotspots, spotlightBeats };
}

/**
 * Extracts deterministic click-focus spotlight beats linking click timestamps and zoom clips.
 * Used by both the camera spotlight engine and CutStudio V2 overlay package export.
 */
export function extractSpotlightBeats(
  track: CursorTrack,
  zoomClips: readonly ZoomClip[],
  options: { enabled?: boolean; strength?: number; radius?: number } = {},
): SpotlightBeat[] {
  const enabled = options.enabled ?? true;
  if (!enabled) return [];
  const defaultStrength = clamp(options.strength ?? DEFAULT_SPOTLIGHT_STRENGTH, 0, 1);
  const defaultRadius = clamp(options.radius ?? DEFAULT_SPOTLIGHT_RADIUS, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS);
  const clicks = safeCursorEvents(track.events, track.durationMs).filter((e) => e.kind === "click");
  const beats: SpotlightBeat[] = [];
  const coveredZoomIds = new Set<string>();

  for (const click of clicks) {
    const matchedZoom =
      zoomClips.find((z) => click.tMs >= z.startMs - 150 && click.tMs <= z.endMs + 150) ?? null;
    if (matchedZoom && matchedZoom.spotlight === false) continue;
    if (matchedZoom) coveredZoomIds.add(matchedZoom.id);
    const strength = clamp(matchedZoom?.spotlightStrength ?? defaultStrength, 0, 1);
    const radius = clamp(matchedZoom?.spotlightRadius ?? defaultRadius, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS);
    const focusX = Math.round(clamp(click.x ?? matchedZoom?.focusX ?? 0.5, 0, 1) * 10000) / 10000;
    const focusY = Math.round(clamp(click.y ?? matchedZoom?.focusY ?? 0.5, 0, 1) * 10000) / 10000;
    beats.push({
      id: `spotlight-${beats.length + 1}`,
      timeMs: Math.round(click.tMs),
      startMs: matchedZoom ? matchedZoom.startMs : Math.max(0, Math.round(click.tMs - 220)),
      endMs: matchedZoom ? matchedZoom.endMs : Math.min(track.durationMs, Math.round(click.tMs + 1100)),
      focusX,
      focusY,
      zoomClipId: matchedZoom?.id ?? null,
      scale: matchedZoom?.scale ?? 1.5,
      springPreset: matchedZoom?.springPreset ?? "smooth",
      strength,
      radius,
      trigger: "click",
      label: click.label ?? matchedZoom?.label ?? `Click Focus #${beats.length + 1}`,
    });
  }

  for (const zoom of zoomClips) {
    if (coveredZoomIds.has(zoom.id) || zoom.spotlight === false) continue;
    beats.push({
      id: `spotlight-${beats.length + 1}`,
      timeMs: Math.round(zoom.startMs + Math.min(280, (zoom.endMs - zoom.startMs) * 0.25)),
      startMs: zoom.startMs,
      endMs: zoom.endMs,
      focusX: Math.round(clamp(zoom.focusX, 0, 1) * 10000) / 10000,
      focusY: Math.round(clamp(zoom.focusY, 0, 1) * 10000) / 10000,
      zoomClipId: zoom.id,
      scale: zoom.scale,
      springPreset: zoom.springPreset,
      strength: clamp(zoom.spotlightStrength ?? defaultStrength, 0, 1),
      radius: clamp(zoom.spotlightRadius ?? defaultRadius, MIN_SPOTLIGHT_RADIUS, MAX_SPOTLIGHT_RADIUS),
      trigger: "zoom",
      label: zoom.label ?? `Zoom Focus #${beats.length + 1}`,
    });
  }

  beats.sort((a, b) => a.timeMs - b.timeMs || a.startMs - b.startMs);
  return beats.map((beat, idx) => ({ ...beat, id: `spotlight-${idx + 1}` }));
}

export function applyAutoZoomToProject(
  project: ScreenForgeProject,
  options: AutoZoomOptions = {},
): { project: ScreenForgeProject; result: AutoZoomResult } {
  const cursorTrack = parseCursorTrack(project.cursorTrack);
  const currentSpot = resolveSpotlightConfig(project.stage);
  const spotlightEnabled = options.spotlightEnabled ?? currentSpot.enabled;
  const spotlightStrength = clamp(options.spotlightStrength ?? currentSpot.strength, 0, 1);
  const spotlightRadius = clamp(
    options.spotlightRadius ?? currentSpot.radius,
    MIN_SPOTLIGHT_RADIUS,
    MAX_SPOTLIGHT_RADIUS,
  );
  const result = generateAutoZoom(cursorTrack, {
    ...options,
    spotlightEnabled,
    spotlightStrength,
    spotlightRadius,
  });
  const nextProject: ScreenForgeProject = {
    ...project,
    cursorTrack,
    stage: {
      ...project.stage,
      spotlightEnabled,
      spotlightStrength,
      spotlightRadius,
    },
    updatedAt: new Date().toISOString(),
    zoomClips: result.zoomClips,
    keystrokes: result.keystrokes,
  };
  return { project: nextProject, result };
}
