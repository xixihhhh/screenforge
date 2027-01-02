import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SPRING_PRESETS,
  clampCameraViewport,
  createCameraEvaluator,
  createDemoProject,
  evaluateCameraAt,
  evaluateCameraTimeline,
  stepSpring1D,
  type SpringPreset,
} from "../../src/browser-engine.js";

describe("2nd-Order Spring-Damper Camera Physics Engine", () => {
  it("converges smoothly to target across all 4 spring presets", () => {
    const presets: SpringPreset[] = ["snappy", "smooth", "cinematic", "mechanical"];
    for (const preset of presets) {
      const params = SPRING_PRESETS[preset];
      let state = { value: 0, velocity: 0 };
      // Simulate 3 seconds at 120Hz
      for (let i = 0; i < 360; i++) {
        state = stepSpring1D(state, 1.0, params, 1 / 120);
      }
      expect(Math.abs(state.value - 1.0)).toBeLessThan(0.01);
      expect(Math.abs(state.velocity)).toBeLessThan(0.02);
    }
  });

  it("maintains strict frame-rate independence across 24fps, 30fps, and 60fps via fixed 1/120s sub-stepping", () => {
    const project = createDemoProject();
    const frames24 = evaluateCameraTimeline(project, 24);
    const frames30 = evaluateCameraTimeline(project, 30);
    const frames60 = evaluateCameraTimeline(project, 60);

    // At exactly t = 3000ms (integer frame index at 24fps=72, 30fps=90, 60fps=180)
    const f24 = frames24[72]!;
    const f30 = frames30[90]!;
    const f60 = frames60[180]!;
    const direct = evaluateCameraAt(project, 3000);

    expect(f24.timelineMs).toBeCloseTo(3000, 1);
    expect(f30.timelineMs).toBeCloseTo(3000, 1);
    expect(f60.timelineMs).toBeCloseTo(3000, 1);

    expect(f24.scale).toBeCloseTo(f60.scale, 4);
    expect(f30.scale).toBeCloseTo(f60.scale, 4);
    expect(direct.scale).toBeCloseTo(f60.scale, 4);

    expect(f24.cx).toBeCloseTo(f60.cx, 4);
    expect(f30.cy).toBeCloseTo(f60.cy, 4);
    expect(direct.cx).toBeCloseTo(f60.cx, 4);
  });

  it("clamps camera viewport strictly inside [0..1] source bounds at all extreme corners (zero black edge leaks)", () => {
    const corners: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
      [-0.5, 1.5],
      [0.01, 0.99],
    ];
    const scales = [1.0, 1.25, 2.0, 3.5];

    for (const [cx, cy] of corners) {
      for (const scale of scales) {
        const res = clampCameraViewport(cx, cy, scale);
        expect(res.viewport.x).toBeGreaterThanOrEqual(0);
        expect(res.viewport.y).toBeGreaterThanOrEqual(0);
        expect(res.viewport.x + res.viewport.width).toBeLessThanOrEqual(1 + 1e-12);
        expect(res.viewport.y + res.viewport.height).toBeLessThanOrEqual(1 + 1e-12);
        expect(res.viewport.width).toBeCloseTo(1 / scale, 6);
        expect(res.viewport.height).toBeCloseTo(1 / scale, 6);
      }
    }
  });

  it("enforces zero black edge leaks across every single frame of a corner-targeting zoom timeline", () => {
    const project = createDemoProject();
    project.zoomClips = [
      {
        id: "corner-tl",
        startMs: 500,
        endMs: 3000,
        scale: 3.5,
        focusX: 0.0,
        focusY: 0.0,
        followCursor: false,
        springPreset: "snappy",
      },
      {
        id: "corner-br",
        startMs: 3500,
        endMs: 6500,
        scale: 3.2,
        focusX: 1.0,
        focusY: 1.0,
        followCursor: false,
        springPreset: "mechanical",
      },
    ];
    const frames = evaluateCameraTimeline(project, 60);
    for (const f of frames) {
      expect(f.viewport.x).toBeGreaterThanOrEqual(0);
      expect(f.viewport.y).toBeGreaterThanOrEqual(0);
      expect(f.viewport.x + f.viewport.width).toBeLessThanOrEqual(1 + 1e-9);
      expect(f.viewport.y + f.viewport.height).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it("smooths high-frequency cursor jitter into silky motion", () => {
    const project = createDemoProject();
    // Inject synthetic high-frequency jitter around x=0.5
    project.cursorTrack.events = Array.from({ length: 120 }, (_, i) => ({
      tMs: i * 25,
      kind: "move" as const,
      x: 0.5 + (i % 2 === 0 ? 0.05 : -0.05),
      y: 0.5 + (i % 2 === 0 ? -0.04 : 0.04),
    }));
    project.source.durationMs = 3000;
    project.videoSegments = [{ id: "s1", startMs: 0, endMs: 3000, sourceInMs: 0, muted: false, speed: 1 }];
    project.zoomClips = [];

    const frames = evaluateCameraTimeline(project, 60);
    let rawJitter = 0;
    let smoothJitter = 0;
    for (let i = 1; i < frames.length; i++) {
      rawJitter += Math.abs(frames[i]!.cursor.rawX - frames[i - 1]!.cursor.rawX);
      smoothJitter += Math.abs(frames[i]!.cursor.x - frames[i - 1]!.cursor.x);
    }
    expect(smoothJitter).toBeLessThan(rawJitter * 0.5);
  });

  it("outputs directional velocity vector and motion blur during zoom transitions", () => {
    const project = createDemoProject();
    const frames = evaluateCameraTimeline(project, 60);
    const maxMotionBlur = Math.max(...frames.map((f) => f.motionBlurMagnitude));
    const maxSpeed = Math.max(...frames.map((f) => f.speed));
    const restStart = frames[0]!;

    expect(restStart.speed).toBe(0);
    expect(restStart.motionBlurMagnitude).toBe(0);
    expect(maxSpeed).toBeGreaterThan(0.15);
    expect(maxMotionBlur).toBeGreaterThan(0.03);
    expect(maxMotionBlur).toBeLessThanOrEqual(1);
  });

  it("tracks active click ripples and pressed cursor states over time", () => {
    const project = createDemoProject();
    const firstClick = project.cursorTrack.events.find((e) => e.kind === "click")!;
    expect(firstClick).toBeDefined();

    const before = evaluateCameraAt(project, firstClick.tMs - 80);
    const during = evaluateCameraAt(project, firstClick.tMs + 60);
    const mid = evaluateCameraAt(project, firstClick.tMs + 260);
    const after = evaluateCameraAt(project, firstClick.tMs + 700);

    expect(before.activeRipples.length).toBe(0);
    expect(during.activeRipples.length).toBeGreaterThan(0);
    expect(during.cursor.pressed).toBe(true);
    expect(mid.activeRipples[0]!.radiusNorm).toBeGreaterThan(during.activeRipples[0]!.radiusNorm);
    expect(mid.activeRipples[0]!.opacity).toBeLessThan(during.activeRipples[0]!.opacity);
    expect(after.activeRipples.length).toBe(0);
    expect(after.cursor.pressed).toBe(false);
  });

  it("smoothly shrinks Webcam PiP during zoom when shrinkOnZoom is enabled", () => {
    const project = createDemoProject();
    const unzoomed = evaluateCameraAt(project, 0);
    const zoomed = evaluateCameraAt(project, 3300);

    expect(unzoomed.webcamScaleFactor).toBeCloseTo(1.0, 2);
    expect(zoomed.scale).toBeGreaterThan(1.4);
    expect(zoomed.webcamScaleFactor).toBeLessThan(0.95);
    expect(zoomed.webcamScaleFactor).toBeGreaterThanOrEqual(0.65);
  });

  it("provides fast O(1) scrubbing evaluator matching direct ODE evaluation", () => {
    const project = createDemoProject();
    const evaluator = createCameraEvaluator(project, 60);
    const sampleTimes = [0, 1250, 3100, 7450, 12900, 15900];
    for (const t of sampleTimes) {
      const cached = evaluator.at(t);
      const direct = evaluateCameraAt(project, t);
      expect(cached.scale).toBeCloseTo(direct.scale, 2);
      expect(cached.cx).toBeCloseTo(direct.cx, 2);
      expect(cached.cy).toBeCloseTo(direct.cy, 2);
    }
  });

  it("guarantees src/browser-engine.ts and its transitive modules have ZERO Node-only imports", () => {
    const browserFiles = [
      "src/browser-engine.ts",
      "src/types/project.ts",
      "src/engine/timeline.ts",
      "src/engine/spring-camera.ts",
      "src/engine/auto-zoom.ts",
      "src/engine/silence-cut.ts",
      "src/engine/demo-project.ts",
      "src/export/captions.ts",
      "src/export/fcpxml.ts",
      "src/export/shot-manifest.ts",
      "src/export/cutstudio-overlay.ts",
      "src/render/ffmpeg-plan.ts",
    ];
    for (const rel of browserFiles) {
      const code = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(code).not.toMatch(/from\s+["']node:/);
      expect(code).not.toMatch(/from\s+["']sql\.js["']/);
    }
  });
});
