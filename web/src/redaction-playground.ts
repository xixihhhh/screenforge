/// <reference types="vite/client" />
import { safeCursorEvents } from "../../src/engine/cursor-privacy.js";
import type { CursorEvent, ModifierKey } from "../../src/types/project.js";
import stillRaw from "../proof/still-raw.png";
import stillMasked from "../proof/still-masked.png";
import motionRaw from "../proof/motion-raw.png";
import motionLate from "../proof/motion-late.png";
import motionMasked from "../proof/motion-masked.png";
import pixels from "../proof/pixels.json";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const labels = [...document.querySelectorAll<HTMLElement>("[data-zh]")].map(el => ({ el, en: el.textContent! }));
const url = new URL(location.href);
let zh = /^(zh|zh-cn)/i.test(url.searchParams.get("lang") || navigator.language);
const t = (en: string, cn: string) => zh ? cn : en;

function localize() {
  document.documentElement.lang = t("en", "zh-CN");
  for (const { el, en } of labels) el.textContent = t(en, el.dataset.zh!);
  $("language").textContent = t("中文", "English");
  const lang = t("en", "zh");
  $<HTMLAnchorElement>("studio").href = (url.protocol === "file:" ? "https://xixihhhh.github.io/screenforge/" : "./") + "?lang=" + lang;
  render();
}

$("language").addEventListener("click", () => {
  zh = !zh;
  if (/^https?:$/.test(url.protocol)) {
    url.searchParams.set("lang", t("en", "zh"));
    history.replaceState(null, "", url);
  }
  localize();
});

const images = {
  still: { raw: stillRaw, late: stillMasked, masked: stillMasked },
  motion: { raw: motionRaw, late: motionLate, masked: motionMasked },
};
let shot: keyof typeof images = "still";
let before: "raw" | "late" = "raw";
const split = $<HTMLInputElement>("split");
function slide() {
  $("stage").style.setProperty("--split", split.value + "%");
  split.setAttribute("aria-valuetext", split.value + "% " + $(before).textContent);
}
split.addEventListener("input", slide);

function render() {
  document.title = t("Redaction playground and zero-text telemetry", "录屏遮罩与零文本遥测") + " | ScreenForge";
  for (const id of ["still", "motion", "raw", "late"]) {
    $(id).setAttribute("aria-pressed", String(id === shot || id === before));
  }
  for (const id of ["before", "left-edge"]) $<HTMLImageElement>(id).src = images[shot][before];
  for (const id of ["source-mask", "right-edge"]) $<HTMLImageElement>(id).src = images[shot].masked;
  const count = (n: number) => n.toLocaleString("en-US") + t(" changed px", " 个差异像素");
  $("left-title").textContent = $(before).textContent;
  const control = pixels.control.toLocaleString("en-US");
  $("control").textContent = t(`Without masks, ${control} pixels changed across the same pairs.`,
    `同样的帧对在未遮罩时有 ${control} 个像素发生变化。`);
  $("left-count").textContent = count(pixels.frames[`${shot}-${before}`]);
  $("right-count").textContent = count(pixels.frames[`${shot}-masked`]);
  $("frame-note").textContent = before === "raw"
    ? t("We rendered two sets of sample credentials. Only the original frame changes. Try the late cover in motion.",
      "我们渲染了两组虚构邮箱和令牌，只有原图发生变化。切到运动帧试试后期遮罩。")
    : shot === "still"
      ? t("Both covers work on a still. Switch to motion blur and watch the left edge.",
        "静态时两种遮罩都能盖住文字。切到运动模糊，留意左边缘。")
      : t("A late cover misses the trail of the “d”. Masking before the zoom removes it from every sample.",
        "后期遮罩漏出了字母 d 的拖影。先在源图层遮住文字，每次采样就都不会带出它。");
  split.setAttribute("aria-label", t("Compare with source mask", "与源图层遮罩对比"));
  slide();
}

for (const id of ["still", "motion"] as const) {
  $(id).addEventListener("click", () => {
    if (shot !== id) {
      shot = id;
      before = id === "motion" ? "late" : "raw";
      render();
    }
  });
}
for (const id of ["raw", "late"] as const) {
  $(id).addEventListener("click", () => { before = id; render(); });
}

// Only the test area participates. Use the production event whitelist and
// page-recorder's editable/IME exclusions. Never access event.key, input
// values, composition data or paste contents.
const form = $<HTMLFormElement>("input-test");
const events: CursorEvent[] = [];
let start = performance.now();
function record(event: MouseEvent | WheelEvent | KeyboardEvent) {
  if (!event.isTrusted || document.hidden || event.composedPath().some(target =>
    target instanceof Element && target.matches("input, textarea, select, [role=textbox], [contenteditable], [data-sforge-ignore], [data-capture-controls], iframe"))) return;
  const tMs = Math.round(performance.now() - start);
  let candidate: CursorEvent;
  if (event instanceof KeyboardEvent) {
    if (event.isComposing || event.repeat || event.keyCode === 229 || event.altKey ||
        event.getModifierState("AltGraph") || !(event.ctrlKey || event.metaKey)) return;
    const code = event.code;
    const key = /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase()
      : /^Digit[0-9]$/.test(code) ? code.slice(5)
      : /^(Enter|Escape|Tab|Space|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(code) ? code : null;
    if (!key) return;
    const modifiers: ModifierKey[] = [];
    if (event.ctrlKey) modifiers.push("Ctrl");
    if (event.metaKey) modifiers.push("Meta");
    if (event.shiftKey) modifiers.push("Shift");
    if (event.ctrlKey && event.shiftKey && key === "k") event.preventDefault();
    candidate = { kind: "keydown", tMs, modifiers, key };
  } else {
    if (event.type === "click" && !event.detail) return;
    const x = Number((event.clientX / Math.max(1, innerWidth)).toFixed(4));
    const y = Number((event.clientY / Math.max(1, innerHeight)).toFixed(4));
    candidate = event instanceof WheelEvent
      ? { kind: "scroll", tMs, x, y, deltaX: event.deltaX, deltaY: event.deltaY }
      : { kind: "click", tMs, x, y, button: "left" };
  }
  events.push(...safeCursorEvents([candidate]));
  if (events.length > 8) events.shift();
  const log = $("log");
  log.textContent = "[\n  " + events.map(item => JSON.stringify(item)).join(",\n  ") + "\n]";
  log.scrollTop = log.scrollHeight;
}
form.addEventListener("submit", e => e.preventDefault());
form.addEventListener("click", record);
form.addEventListener("wheel", record, { passive: true });
form.addEventListener("keydown", record);
function clear() {
  form.reset();
  events.length = 0;
  $("log").textContent = "[]";
  start = performance.now();
}
$("clear").addEventListener("click", clear);
window.addEventListener("pagehide", clear);

localize();
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol) && import.meta.env.PROD) {
  void navigator.serviceWorker.register("./sw.js").catch(() => { /* The page also works without storage. */ });
}
