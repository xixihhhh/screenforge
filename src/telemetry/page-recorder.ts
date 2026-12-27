/** Standalone ES module for a developer's own demo page. No runtime imports,
 * network calls, storage, form values, page titles, selectors or URLs. */
import type { CursorEvent, CursorTrack, ModifierKey } from "../types/project.js";

export interface PageTelemetry extends CursorTrack {
  format: "sforge-telemetry";
}

export interface PageRecording {
  stop: () => PageTelemetry;
  download: () => void;
}

let active = false;

/** Invoke from a visible Start button. A real gesture AND affirmative consent
 * are required. Loading this module alone never attaches a listener. */
export function startPageRecorder(): PageRecording | null {
  if (active || window !== window.top || !navigator.userActivation?.isActive ||
      !/^https?:$/.test(location.protocol)) return null;
  const zh = navigator.language.startsWith("zh");
  if (!window.confirm(zh
    ? "同意在你有权录制的当前演示页记录点击位置、滚轮和组合快捷键吗？数据只保存在本页内存中，停止后可下载。"
    : "Allow click positions, wheel movements and modified shortcuts on this demo page you are authorized to record? Data stays in memory until you download it.")) return null;
  const started = performance.now();
  const controller = new AbortController();
  const { signal } = controller;
  const events: CursorEvent[] = [];
  const sourceWidth = window.innerWidth;
  const sourceHeight = window.innerHeight;
  const elapsed = () => Math.round(performance.now() - started);
  let result: PageTelemetry | undefined;
  const stop = () => {
    if (!result) {
      controller.abort();
      active = false;
      result = { format: "sforge-telemetry", version: "1.0", sourceWidth, sourceHeight,
        durationMs: Math.max(1, elapsed()), events };
    }
    return result;
  };
  const record = (event: CursorEvent) => {
    events.push(event);
    if (events.length >= 50000) stop();
  };
  const ignore = (event: Event) => !event.isTrusted || document.hidden ||
    event.composedPath().some(target => target instanceof Element &&
      (target.matches("input, textarea, select, [role=textbox], [contenteditable], [data-sforge-ignore], [data-capture-controls], iframe") ||
        (target instanceof HTMLElement && target.isContentEditable)));
  const point = (event: MouseEvent) => ({
    x: Math.min(1, Math.max(0, event.clientX / Math.max(1, innerWidth))),
    y: Math.min(1, Math.max(0, event.clientY / Math.max(1, innerHeight))),
  });
  const options = { capture: true, passive: true, signal };
  active = true;
  window.addEventListener("click", event => {
    if (ignore(event) || !event.detail) return;
    record({ tMs: elapsed(), kind: "click", ...point(event), button: "left" });
  }, options);
  window.addEventListener("wheel", event => {
    if (ignore(event)) return;
    record({ tMs: elapsed(), kind: "scroll", ...point(event), deltaX: event.deltaX, deltaY: event.deltaY });
  }, options);
  window.addEventListener("keydown", event => {
    // Never read event.key. Derive only a limited shortcut from its physical
    // key code after excluding text, AltGr, dead keys and IME composition.
    if (ignore(event) || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.getModifierState("AltGraph") || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const code = event.code;
    const key = /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase()
      : /^Digit[0-9]$/.test(code) ? code.slice(5)
      : /^(Enter|Escape|Tab|Space|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(code) ? code : null;
    if (!key) return;
    const modifiers: ModifierKey[] = [];
    if (event.ctrlKey) modifiers.push("Ctrl");
    if (event.metaKey) modifiers.push("Meta");
    if (event.shiftKey) modifiers.push("Shift");
    record({ kind: "keydown", tMs: elapsed(), modifiers, key });
  }, options);
  window.addEventListener("pagehide", stop, { signal, once: true });
  return {
    stop,
    download() {
      const data = new Blob([JSON.stringify(stop())], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(data);
      link.download = "demo.sforge-telemetry.json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },
  };
}
