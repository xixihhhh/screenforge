// Run after npm run build:core. The page ships the measured frames, so a
// normal site build needs neither a native font nor a media pipeline.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { createDemoProject, evaluateCameraAt, normalizeProject, renderStageFrame, sourceMaskBounds } from "../dist/index.js";

const dir = new URL("../web/proof/", import.meta.url);
mkdirSync(dir, { recursive: true });
const w = 960, h = 540, scale = 2.2;
const width = Math.round(w * scale), height = Math.round(h * scale);
const left = (width - w) / 2, top = (height - h) / 2;
const fields = [
  { y: 249, label: "Owner email", a: "dev.team@example.test", b: "ops.unit@example.test" },
  { y: 408, label: "Access token", a: "demo_7Jk6UX_4Ks3pH9F1", b: "mock_3Md4ZP_8Aw9qC2L5" },
];

// Synthetic credentials and a reserved .test address. Only the two values
// change between inputs. Both pass through the real Studio compositor.
function settings(variant) {
  const source = createCanvas(width, height);
  const ctx = source.getContext("2d");
  const box = (x, y, ww, hh, radius, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, ww, hh, radius);
    ctx.fill();
  };
  const text = (value, x, y, font, color) => {
    ctx.fillStyle = color;
    ctx.font = font;
    ctx.fillText(value, x, y);
  };
  const sans = "Arial, sans-serif";
  box(0, 0, width, height, 0, "#eef2f6");
  ctx.translate(left, top);
  box(-60, -40, w + 120, 110, 0, "#202939");
  for (const [i, color] of ["#fd755c", "#ffcb62", "#5bd5ae"].entries()) {
    box(32 + i * 26, 28, 14, 14, 7, color);
  }
  box(220, 13, 520, 44, 12, "#313c4f");
  text("studio.example.test / settings", 332, 42, "21px " + sans, "#dce3ef");
  box(65, 110, 48, 48, 12, "#1552af");
  ctx.strokeStyle = "white";
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(83, 130, 7, 0, 2 * Math.PI);
  ctx.moveTo(89, 135);
  ctx.lineTo(99, 145);
  ctx.lineTo(103, 141);
  ctx.stroke();
  text("API access", 131, 148, "bold 39px " + sans, "#172435");
  box(740, 113, 154, 42, 21, "#cfebdf");
  box(757, 129, 10, 10, 5, "#137455");
  text("Sandbox", 779, 142, "bold 22px " + sans, "#126049");
  const masks = [];
  for (const { y, label, ...values } of fields) {
    text(label, 68, y - 32, "bold 26px " + sans, "#35435b");
    box(65, y - 12, 830, 91, 12, "#c8d3df");
    box(67, y - 10, 826, 87, 10, "#ffffff");
    text(values[variant], 99, y + 47, "bold 40px Menlo, monospace", "#a62620");
    const textWidth = Math.ceil(ctx.measureText(values.a).width);
    assert(textWidth < 690 && ctx.measureText(values.b).width <= textWidth);
    masks.push({ id: "value-" + y, x: (left + 95) / width, y: (top + y + 3) / height,
      width: (textWidth + 8) / width, height: 58 / height, color: "#192338" });
    for (const delta of [0, 9]) {
      box(827 - delta, y + 14 + delta, 27, 31, 5, "#677695");
      box(830 - delta, y + 17 + delta, 21, 25, 3, "#ffffff");
    }
  }
  return { source, masks };
}

const a = settings("a"), b = settings("b");
const base = createDemoProject();
const raw = normalizeProject({
  ...base, source: { width, height, durationMs: 2400, fps: 30, syntheticDemo: false },
  stage: { ...base.stage, paddingPct: 0, cornerRadius: 0, shadowStrength: 0, windowFrame: "none",
    cursorVisible: false, motionBlurStrength: 1 },
  webcam: { ...base.webcam, enabled: false }, audio: { ...base.audio, captions: [] },
  cursorTrack: { ...base.cursorTrack, events: [] }, zoomClips: [], keystrokes: [],
  videoSegments: [{ id: "sample", sourceInMs: 0, startMs: 0, endMs: 2400, speed: 1, muted: true }],
});
const masked = { ...raw, redactionMasks: a.masks };
const camera = evaluateCameraAt(raw, 700);

// The late cover is a control. It covers the full projected rectangle only
// after compositing, missing samples outside that rectangle during motion.
function render(canvas, source, mode, blur, angle = Math.PI, pan = 0) {
  const ctx = canvas.getContext("2d");
  const viewport = { x: (left + pan) / width, y: top / height, width: w / width, height: h / height };
  const frame = { ...camera, viewport, scale, motionBlurMagnitude: blur, motionBlurAngleRad: angle };
  renderStageFrame(ctx, mode === "masked" ? masked : raw, frame, canvas.width, canvas.height, { videoEl: source });
  if (mode === "late") {
    for (const mask of a.masks) {
      const rect = sourceMaskBounds(mask, width, height);
      ctx.fillStyle = mask.color;
      ctx.fillRect(rect.x - left, rect.y - top, rect.width, rect.height);
    }
  }
  return Buffer.from(canvas.data());
}

function changedPixels(first, second) {
  let differences = 0;
  for (let i = 0; i < first.length; i += 4) {
    if (first.readUInt32LE(i) !== second.readUInt32LE(i)) differences++;
  }
  return differences;
}

const result = { pairs: 72, width: 512, height: 288, changed: 0, control: 0, frames: {} };
const test = createCanvas(result.width, result.height);
for (let i = 0; i < result.pairs; i++) {
  const angle = i * 2 * Math.PI / result.pairs;
  const compare = mode => changedPixels(...[a, b].map(({ source }) =>
    render(test, source, mode, 1, angle, Math.round(Math.sin(angle) * 48))));
  const control = compare("raw");
  assert(control > 0);
  result.control += control;
  result.changed += compare("masked");
}
assert.equal(result.changed, 0);
assert.equal(result.pairs * result.width * result.height, 10616832);

const display = createCanvas(w, h);
let stillLate;
for (const shot of ["still", "motion"]) {
  for (const mode of ["raw", "late", "masked"]) {
    const name = shot + "-" + mode;
    const blur = shot === "motion" ? 1 : 0;
    const alternate = render(display, b.source, mode, blur);
    const shown = render(display, a.source, mode, blur);
    const count = changedPixels(shown, alternate);
    assert.equal(count > 0, mode === "raw" || (blur === 1 && mode === "late"));
    result.frames[name] = count;
    // Static covers coincide. Ship one copy for both sides of that comparison.
    if (name === "still-late") { stillLate = shown; continue; }
    if (name === "still-masked") assert(shown.equals(stillLate));
    writeFileSync(new URL(name + ".png", dir), display.toBuffer("image/png"));
  }
}
writeFileSync(new URL("pixels.json", dir), JSON.stringify(result, null, 2) + "\n");
console.log(result);
