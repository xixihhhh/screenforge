import type { CursorEvent, ModifierKey } from "../types/project.js";

const actionKey = /^(?:Enter|Return|Escape|Esc|Tab|Space|Backspace|Delete|Arrow(?:Up|Down|Left|Right)|Home|End|PageUp|PageDown|F(?:[1-9]|1[0-9]|2[0-4]))$/;

/** A printable key with Shift, Option or AltGr can be ordinary text. Allow
 * only named actions or an ASCII shortcut chord. Never store arbitrary key strings. */
export function isShortcutKey(key: unknown, modifiers: readonly ModifierKey[] = []): key is string {
  if (typeof key !== "string" || !Array.isArray(modifiers)) return false;
  const ctrl = modifiers.includes("Ctrl");
  const meta = modifiers.includes("Meta");
  const alt = modifiers.includes("Alt");
  if (actionKey.test(key)) return ctrl || meta || alt;
  return (meta || (ctrl && !alt)) && /^[a-zA-Z0-9]$/.test(key);
}

/** Rebuild the public event shape on import and persistence, including for
 * legacy recordings. Never retain text fields attached to pointer events. */
export function safeCursorEvents(raw: readonly unknown[], durationMs = Infinity): CursorEvent[] {
  const events: CursorEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const kind = e.kind;
    if (kind !== "move" && kind !== "click" && kind !== "scroll" && kind !== "keydown") continue;
    if (e.origin === "recorder" || e.target === "capture-controls") continue;
    if (typeof e.tMs !== "number" || !Number.isFinite(e.tMs) || e.tMs < 0 || e.tMs > durationMs) continue;
    const event: CursorEvent = { tMs: e.tMs, kind };
    if (typeof e.x === "number" && Number.isFinite(e.x)) event.x = Math.min(1, Math.max(0, e.x));
    if (typeof e.y === "number" && Number.isFinite(e.y)) event.y = Math.min(1, Math.max(0, e.y));
    if (kind === "keydown") {
      const mods = Array.isArray(e.modifiers) ? e.modifiers.filter(
        (m): m is ModifierKey => m === "Meta" || m === "Ctrl" || m === "Alt" || m === "Shift",
      ) : [];
      if (!isShortcutKey(e.key, mods)) continue;
      event.modifiers = [...new Set(mods)];
      event.key = e.key;
    } else {
      if (kind === "click" && (e.button === "left" || e.button === "right" || e.button === "middle")) event.button = e.button;
      if (kind === "scroll" && typeof e.deltaX === "number" && Number.isFinite(e.deltaX)) event.deltaX = e.deltaX;
      if (kind === "scroll" && typeof e.deltaY === "number" && Number.isFinite(e.deltaY)) event.deltaY = e.deltaY;
      if (typeof e.label === "string" && e.label.trim()) event.label = e.label.trim();
    }
    events.push(event);
  }
  return events.sort((a, b) => a.tMs - b.tMs);
}
