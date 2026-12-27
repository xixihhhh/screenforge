import { createCanvas } from "@napi-rs/canvas";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildFfmpegRenderPlan, createDemoProject, evaluateCameraAt, generateAutoZoom, generateKeystrokeClips,
  normalizeProject, parseCursorTrack, renderStageFrame, sourceMaskBounds, validateProject,
  type CursorTrack, type RedactionMask, type ScreenForgeProject,
} from "../../src/index.js";
import { composeFrames } from "../../src/render/frame-compositor.js";
import { ffmpeg } from "../media-fixtures.js";

const width = 320, height = 180;
const mask: RedactionMask = { id: "field", x: 0.375, y: 0.4, width: 0.25, height: 0.2, color: "#101010" };
const rect = sourceMaskBounds(mask, width, height);

function fixture(masks: RedactionMask[]) {
  const base = createDemoProject();
  return normalizeProject({
    ...base,
    source: { width, height, durationMs: 2400, fps: 30, syntheticDemo: false },
    stage: { ...base.stage, cursorVisible: false, motionBlurStrength: 1, paddingPct: 0,
      shadowStrength: 0, cornerRadius: 0, windowFrame: "none" },
    webcam: { ...base.webcam, enabled: false },
    audio: { ...base.audio, muted: true, captions: [] },
    cursorTrack: { ...base.cursorTrack, durationMs: 2400, events: [] },
    keystrokes: [], zoomClips: [], redactionMasks: masks,
    videoSegments: [{ id: "s", sourceInMs: 0, startMs: 0, endMs: 2400, speed: 1, muted: true }],
  });
}

function source(color: string) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#566778";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = color;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  return canvas;
}

const a = source("#ff00ff");
const b = source("#00ff00");
function paint(project: ScreenForgeProject, input: typeof a, angle: number, time = 700, blur = 1) {
  const canvas = createCanvas(640, 360);
  const ctx = canvas.getContext("2d");
  const frame = { ...evaluateCameraAt(project, time), sourceMs: time, scale: 2,
    viewport: { x: 0.24, y: 0.25, width: 0.5, height: 0.5 },
    motionBlurMagnitude: blur, motionBlurAngleRad: angle };
  renderStageFrame(ctx as unknown as CanvasRenderingContext2D, project, frame, 640, 360,
    { videoEl: input as unknown as HTMLCanvasElement });
  return Buffer.from(canvas.data());
}

describe("Source redaction before spring crop and blur", () => {
  it("removes every differing pixel in the main frame and both shifted copies, in every travel direction", () => {
    const raw = fixture([]);
    const covered = fixture([mask]);
    const original = Buffer.from(a.data());
    const alreadyCovered = source("#101010");
    const control = paint(raw, a, 0, 700, 0);
    for (const angle of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.73]) {
      const rawA = paint(raw, a, angle);
      const rawB = paint(raw, b, angle);
      expect(rawA.equals(rawB)).toBe(false);
      expect(rawA.equals(control)).toBe(false);
      const maskedA = paint(covered, a, angle);
      const maskedB = paint(covered, b, angle);
      expect(maskedA.equals(maskedB)).toBe(true);
      expect(maskedA.equals(rawA)).toBe(false);
      // The non-secret background must still be visible.
      const sample = (120 * 640 + 24) * 4;
      expect(maskedA.subarray(sample, sample + 4)).toEqual(rawA.subarray(sample, sample + 4));
      // Compare with a physically painted input. Alpha blending repeated
      // trails can round individual color channels on different backends.
      expect(maskedA.equals(paint(raw, alreadyCovered, angle))).toBe(true);
    }
    expect(a.data().equals(original)).toBe(true);
  });

  it("rounds outwards, preserves native geometry on save, and rejects invalid or transparent masks", () => {
    expect(sourceMaskBounds({ ...mask, x: 0.101, y: 0.249, width: 0.018, height: 0.02 }, 100, 100))
      .toEqual({ x: 10, y: 24, width: 2, height: 3 });
    const project = fixture([mask]);
    expect(normalizeProject(JSON.parse(JSON.stringify(project))).redactionMasks).toEqual([mask]);
    expect(normalizeProject({}).redactionMasks).toEqual([]);
    for (const bad of [{ width: 0 }, { height: -1 }, { x: 0.8 }, { startMs: 200, endMs: 100 },
      { color: "#00000000" }, { color: "transparent" }, { y: NaN }]) {
      const masks = [{ ...mask, ...bad }];
      expect(validateProject({ ...project, redactionMasks: masks }).valid).toBe(false);
      expect(() => normalizeProject({ ...project, redactionMasks: masks })).toThrow(/mask/i);
    }
    expect(() => fixture([mask, mask])).toThrow(/unique ID/);
  });

  it("covers fractional and delayed samples without hiding unrelated times", () => {
    const timed = fixture([{ ...mask, startMs: 500, endMs: 1500 }]);
    for (const at of [476.67, 499.995, 500, 1499.99, 1500.1]) {
      expect(paint(timed, a, 0, at).equals(paint(timed, b, 0, at))).toBe(true);
    }
    for (const at of [100, 1800]) expect(paint(timed, a, 0, at).equals(paint(timed, b, 0, at))).toBe(false);
  });

  it("masks source PTS before FFmpeg retiming, including a fractional trim and a sampled boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "screenforge-mask-"));
    try {
      const files = ["0xff00ff", "0x00ff00"].map((color, i) => {
        const file = join(dir, `${i}.mkv`);
        ffmpeg("-f", "lavfi", "-i", `color=0x556677:s=320x180:r=30:d=2.4,format=rgb24,drawbox=x=${rect.x}:y=${rect.y}:w=${rect.width}:h=${rect.height}:color=${color}:t=fill:enable='between(n,15,44)'`,
          "-frames:v", "72", "-an", "-c:v", "ffv1", "-pix_fmt", "bgra", "-threads", "2", file);
        return file;
      });
      const render = async (file: string, masks: RedactionMask[], speed = 1, sourceInMs = 0, fps = 30) => {
        const project = fixture(masks);
        const seg = project.videoSegments[0]!;
        Object.assign(seg, { speed, sourceInMs, endMs: Math.floor((2400 - sourceInMs) / speed) });
        const plan = { ...buildFfmpegRenderPlan(project, { fps }), width: 160, height: 90 };
        const hash = createHash("sha256");
        const output = composeFrames("ffmpeg", project, plan, { video: { path: file, width, height, durationSec: 2.4 } });
        for await (const frame of output) hash.update(frame);
        return hash.digest("hex");
      };
      const raw = await Promise.all(files.map(file => render(file, [])));
      expect(raw[0]).not.toBe(raw[1]);
      for (const [speed, sourceIn, fps] of [[1.5, 0, 30], [1, 10, 30], [1, 50, 30], [1.75, 26, 24], [0.5, 12, 60]]) {
        // Shrink the selected rectangle by four native pixels and restore
        // the coverage via the same margin the timeline editor stores.
        const padded = { ...mask, x: (rect.x + 4) / width, y: (rect.y + 4) / height, width: (rect.width - 8) / width,
          height: (rect.height - 8) / height, paddingPx: 4 };
        for (const selected of [mask, padded]) {
          const masked = await Promise.all(files.map(file => render(file,
            [{ ...selected, startMs: 500, endMs: 1500 }], speed, sourceIn, fps)));
          expect(masked[0], `${speed}x, in ${sourceIn}ms, ${fps}fps, margin ${selected.paddingPx ?? 0}`).toBe(masked[1]);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("Private pointer telemetry", () => {
  it("drops text, control clicks, out-of-range events and hidden payloads before serialization", () => {
    const events = [
      { kind: "keydown", key: "p" }, { kind: "keydown", key: "P", modifiers: ["Shift"] },
      { kind: "keydown", key: "x", modifiers: ["Ctrl", "Alt"] }, { kind: "keydown", key: "@" },
      { kind: "keydown", key: "user@example.test", modifiers: ["Ctrl"] },
      { kind: "keydown", key: "Enter" }, { kind: "click", origin: "recorder", x: 0.4, y: 0.4 },
      { kind: "click", target: "capture-controls" },
      { kind: "keydown", key: "s", modifiers: ["Meta"], origin: "recorder" },
    ].map((ev, i) => ({ ...ev, tMs: i + 5 }));
    const raw = { durationMs: 1000, events } as unknown as CursorTrack;
    expect(generateAutoZoom(raw).zoomClips).toEqual([]);
    expect(generateKeystrokeClips(raw, { includePlainTyping: true })).toEqual([]);
    const incoming = { ...raw, events: [...events, { kind: "click", tMs: 1500 }, { kind: "move", tMs: 10, key: "secret" },
      { kind: "keydown", tMs: 100, modifiers: ["Ctrl"], key: "s", text: "secret", label: "secret" },
      { kind: "keydown", tMs: 500, modifiers: ["Meta"], key: "k" }] };
    expect(generateKeystrokeClips(incoming as CursorTrack).map(clip => clip.label)).toEqual(["⌃ S", "⌘ K"]);
    const clean = parseCursorTrack(incoming);
    expect(clean.events).toEqual([{ kind: "move", tMs: 10 }, { kind: "keydown", tMs: 100, modifiers: ["Ctrl"], key: "s" },
      { kind: "keydown", tMs: 500, modifiers: ["Meta"], key: "k" }]);
    const reloaded = normalizeProject({ cursorTrack: incoming as CursorTrack,
      source: { durationMs: 1000, width, height, fps: 30 } });
    expect(reloaded.cursorTrack.events).toEqual(clean.events);
    const shortened = normalizeProject({ ...reloaded, cursorTrack: { ...clean, durationMs: 350 } });
    expect(shortened.cursorTrack.events).toEqual(clean.events.slice(0, 2));
    expect(JSON.stringify(reloaded.cursorTrack)).not.toContain("secret");
  });
});
