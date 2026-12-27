import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeStageLayout, createDemoProject, evaluateCameraAt, importPageTelemetry,
  normalizeProject, parsePageTelemetry, resolveOutputDimensions, runCli, sourceMaskBounds,
} from "../../src/index.js";

const secret = "ordinary-text-must-not-survive";
const input = {
  format: "sforge-telemetry", version: "1.0", sourceWidth: 1536, sourceHeight: 864, durationMs: 6000, meta: secret,
  events: [
    { kind: "click", tMs: 1200, x: 731 / 1536, y: 307 / 864, label: secret, key: secret },
    { kind: "keydown", tMs: 1220, key: "v", modifiers: ["Ctrl"], text: secret },
    { kind: "scroll", tMs: 1350, x: 0.8, y: 0.25, deltaY: -124, deltaX: 0, label: secret },
    { kind: "keydown", tMs: 1500, key: "t" },
    { kind: "keydown", tMs: 1800, key: "T", modifiers: ["Shift"] },
    { kind: "keydown", tMs: 2100, key: "t", modifiers: ["Alt", "Ctrl"] },
    { kind: "keydown", tMs: 2200, key: secret, modifiers: ["Meta"] },
    { kind: "click", tMs: 2300, x: -1, y: 0 },
    { kind: "click", tMs: 2400, x: 0.9, y: 1, origin: "recorder" },
    { kind: "click", tMs: 3400, x: 0.52, y: 0.39 },
  ],
};

describe("Authorized page telemetry and native coordinates", () => {
  it("preserves exact click positions, discards injected text and binds source times across cuts", () => {
    const track = parsePageTelemetry(input);
    expect(track.events).toHaveLength(4);
    expect(JSON.stringify(track)).not.toContain(secret);
    const project = importPageTelemetry(normalizeProject({ videoSegments: [
      { id: "cut", startMs: 0, endMs: 3000, sourceInMs: 1000, speed: 1.5, muted: false },
    ] }), input, 100);
    expect(project.zoomClips.map(z => [z.focusX, z.focusY])).toEqual([[731 / 1536, 307 / 864], [0.52, 0.39]]);
    expect(project.zoomClips[0]!.endMs).toBeLessThanOrEqual(project.zoomClips[1]!.startMs);
    const frame = evaluateCameraAt(project, 200);
    expect(frame.sourceMs).toBe(1300);
    expect(frame.activeRipples[0]).toMatchObject({ x: 731 / 1536, y: 307 / 864 });
    expect(project.keystrokes.map(k => k.keys)).toEqual([["⌃", "V"]]);
    expect(() => parsePageTelemetry({ ...input, format: "other" })).toThrow();
    expect(() => importPageTelemetry(project, input, 17000)).toThrow(/overlap/);
  });

  it("imports a page file using the CLI and preserves existing masks, media and edits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "screenforge-page-"));
    try {
      const file = join(dir, "start.sforge.json"), sidecar = join(dir, "demo.sforge-telemetry.json"), out = join(dir, "out.sforge.json");
      const project = createDemoProject();
      project.redactionMasks = [{ id: "a", x: 0.2, y: 0.2, width: 0.18, height: 0.3, paddingPx: 12 }];
      writeFileSync(file, JSON.stringify(project));
      writeFileSync(sidecar, JSON.stringify(input));
      expect(await runCli(["import-telemetry", file, sidecar, "-o", out, "--offset-ms=-10"])).toBe(0);
      const json = readFileSync(out, "utf8");
      expect(json).not.toContain(secret);
      const edited = JSON.parse(json);
      expect(edited.cursorTrack.events[0].tMs).toBe(1190);
      expect(edited.source).toEqual(project.source);
      expect(edited.videoSegments).toEqual(project.videoSegments);
      expect(edited.redactionMasks).toEqual(project.redactionMasks);
      expect(edited.zoomClips).toHaveLength(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("keeps all device geometry proportional across every stage and clamps padded rectangles to source bounds", () => {
    const p = createDemoProject();
    const m = { id: "test", x: 0, y: 0.4, width: 0.25, height: 0.6, paddingPx: 8 };
    expect(sourceMaskBounds(m, 320, 180)).toEqual({ x: 0, y: 64, width: 88, height: 116 });
    for (const bad of [-1, 0.5, Infinity, "8", null]) {
      expect(() => normalizeProject({ redactionMasks: [{ ...m, paddingPx: bad as number }] })).toThrow(/margin/);
    }
    for (const ratio of ["16:9", "9:16", "1:1", "4:3"] as const) {
      const { width, height } = resolveOutputDimensions(ratio, "4k");
      for (const style of ["browser", "macos", "phone", "minimal", "none"] as const) {
        p.stage.windowFrame = style;
        const full = computeStageLayout(p, width, height);
        const small = computeStageLayout(p, width / 3, height / 3);
        for (const key of Object.keys(full) as (keyof typeof full)[]) expect(small[key] * 3).toBeCloseTo(full[key], 6);
        expect(full.contentW / full.contentH).toBeCloseTo(p.source.width / p.source.height, 8);
        if (style === "phone") expect(full.frameW / full.frameH).toBeCloseTo(9 / 16, 8);
      }
    }
  });
});
