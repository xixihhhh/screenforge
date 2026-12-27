import { describe, expect, it } from "vitest";
import {
  createDemoProject,
  formatShortcutTokens,
  generateAutoZoom,
  generateKeystrokeClips,
  mapSourceToTimelineMs,
  mapTimelineToSourceMs,
  normalizeProject,
  parseCursorTrack,
  removeVideoSegment,
  splitVideoSegment,
  toggleProjectSilenceCut,
  trimVideoSegment,
  validateProject,
  type CursorTrack,
} from "../../src/browser-engine.js";

describe("Auto-Zoom, Keystroke HUD & Timeline Operations", () => {
  it("parses and sanitizes raw cursor-track JSON while rejecting invalid input", () => {
    const raw = JSON.stringify({
      sourceWidth: 2560,
      sourceHeight: 1440,
      durationMs: 5000,
      events: [
        { tMs: 2000, kind: "click", x: 1.4, y: -0.2, button: "left" },
        { tMs: 500, kind: "move", x: 0.25, y: 0.35 },
        { tMs: 1200, kind: "unknown", x: 0.5, y: 0.5 },
      ],
    });
    const parsed = parseCursorTrack(raw);
    expect(parsed.events.length).toBe(2);
    expect(parsed.events[0]!.tMs).toBe(500);
    expect(parsed.events[1]!.x).toBe(1);
    expect(parsed.events[1]!.y).toBe(0);
    expect(() => parseCursorTrack("[]")).toThrow(/Invalid cursor track/);
  });

  it("clusters dense clicks & shortcuts into non-overlapping editable Zoom Clips", () => {
    const track: CursorTrack = {
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 12000,
      events: [
        { tMs: 1000, kind: "move", x: 0.2, y: 0.2 },
        { tMs: 1200, kind: "click", x: 0.2, y: 0.2, button: "left", label: "Open Menu" },
        { tMs: 1650, kind: "click", x: 0.23, y: 0.22, button: "left" },
        { tMs: 5500, kind: "keydown", x: 0.8, y: 0.75, key: "k", modifiers: ["Meta"] },
        { tMs: 5900, kind: "click", x: 0.81, y: 0.74, button: "left", label: "Run Action" },
        { tMs: 9200, kind: "click", x: 0.5, y: 0.5, button: "left" },
      ],
    };

    const res = generateAutoZoom(track);
    expect(res.zoomClips.length).toBe(3);
    for (let i = 0; i < res.zoomClips.length; i++) {
      const z = res.zoomClips[i]!;
      expect(z.scale).toBeGreaterThanOrEqual(1.1);
      expect(z.scale).toBeLessThanOrEqual(3.5);
      expect(z.endMs).toBeGreaterThan(z.startMs);
      if (i > 0) {
        expect(z.startMs).toBeGreaterThan(res.zoomClips[i - 1]!.endMs);
      }
    }
    expect(res.zoomClips[0]!.focusX).toBeCloseTo(0.215, 2);
    expect(res.zoomClips[1]!.focusX).toBeCloseTo(0.805, 2);
  });

  it("detects deliberate dwell hotspots when pointer lingers after moving", () => {
    const track: CursorTrack = {
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 6000,
      events: [
        { tMs: 0, kind: "move", x: 0.1, y: 0.1 },
        { tMs: 800, kind: "move", x: 0.7, y: 0.6 },
        { tMs: 1100, kind: "move", x: 0.705, y: 0.605 },
        { tMs: 1600, kind: "move", x: 0.702, y: 0.602 },
        { tMs: 2200, kind: "move", x: 0.2, y: 0.2 },
      ],
    };
    const res = generateAutoZoom(track, { dwellMinMs: 500 });
    expect(res.hotspots.some((h) => h.dwells > 0)).toBe(true);
    expect(res.zoomClips.length).toBeGreaterThanOrEqual(1);
  });

  it("synthesizes crisp grouped Keystroke HUD badges (⌘K, ⇧⌘P, ⌘↵) and ignores noisy plain typing", () => {
    expect(formatShortcutTokens("k", ["Meta"])).toEqual(["⌘", "K"]);
    expect(formatShortcutTokens("p", ["Meta", "Shift"])).toEqual(["⇧", "⌘", "P"]);
    expect(formatShortcutTokens("Enter", [])).toEqual(["↵"]);

    const track: CursorTrack = {
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 8000,
      events: [
        { tMs: 1000, kind: "keydown", key: "k", modifiers: ["Meta"], label: "Command Palette" },
        { tMs: 1050, kind: "keydown", key: "k", modifiers: ["Meta"] }, // bounce duplicate
        { tMs: 1800, kind: "keydown", key: "a" }, // plain typing ignored by default
        { tMs: 2500, kind: "keydown", key: "p", modifiers: ["Shift", "Meta"] },
        { tMs: 4200, kind: "keydown", key: "Enter" },
      ],
    };
    const clips = generateKeystrokeClips(track);
    expect(clips.length).toBe(2);
    expect(clips[0]!.keys).toEqual(["⌘", "K"]);
    expect(clips[1]!.keys).toEqual(["⇧", "⌘", "P"]);
    expect(clips.some(clip => clip.keys.includes("↵"))).toBe(false);
    // Non-overlapping display windows
    expect(clips[1]!.startMs).toBeGreaterThan(clips[0]!.endMs);
  });

  it("resolves adjacent clicks in distant corners into cleanly separated non-overlapping zoom clips", () => {
    const track: CursorTrack = {
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 6000,
      events: [
        { tMs: 1200, kind: "click", x: 0.1, y: 0.1, button: "left" },
        { tMs: 2000, kind: "click", x: 0.9, y: 0.9, button: "left" },
      ],
    };
    const res = generateAutoZoom(track);
    expect(res.zoomClips.length).toBe(2);
    expect(res.zoomClips[1]!.startMs).toBeGreaterThan(res.zoomClips[0]!.endMs);
  });

  it("builds deterministic 16s interactive demo project with zoom beats, keystrokes, captions & 2 silence pauses", () => {
    const demoA = createDemoProject();
    const demoB = createDemoProject();
    expect(demoA).toEqual(demoB);
    expect(demoA.source.durationMs).toBe(16000);
    expect(demoA.zoomClips.length).toBeGreaterThanOrEqual(3);
    expect(demoA.keystrokes.length).toBeGreaterThanOrEqual(3);
    expect(demoA.audio.silenceRegions.length).toBe(2);
    expect(demoA.audio.captions.length).toBe(4);
    expect(demoA.audio.waveformPeaks.length).toBe(160);
    expect(validateProject(demoA).valid).toBe(true);

    const cutDemo = createDemoProject({ applySilenceCut: true });
    expect(cutDemo.videoSegments.length).toBe(3);
    expect(cutDemo.audio.silenceCutEnabled).toBe(true);
    expect(cutDemo.videoSegments[2]!.endMs).toBeLessThan(15000);

    // Non-destructive 1-click toggle off -> on roundtrip
    const toggledOff = toggleProjectSilenceCut(cutDemo, false);
    expect(toggledOff.project.videoSegments.length).toBe(1);
    expect(toggledOff.report.savedMs).toBe(0);
    const toggledOn = toggleProjectSilenceCut(toggledOff.project, true);
    expect(toggledOn.project.videoSegments.length).toBe(3);
    expect(toggledOn.report.savedMs).toBeGreaterThan(2000);
  });

  it("handles split, ripple remove, trim, and timeline<->source mapping accurately", () => {
    const base = [
      { id: "seg-1", startMs: 0, endMs: 10000, sourceInMs: 0, muted: false, speed: 1 },
    ];
    const split = splitVideoSegment(base, 4000);
    expect(split.length).toBe(2);
    expect(split[0]!.endMs).toBe(4000);
    expect(split[1]!.sourceInMs).toBe(4000);

    const splitAgain = splitVideoSegment(split, 7000);
    expect(splitAgain.length).toBe(3);

    // Delete middle segment -> ripples 3rd segment left by 3000ms
    const removed = removeVideoSegment(splitAgain, splitAgain[1]!.id);
    expect(removed.length).toBe(2);
    expect(removed[1]!.startMs).toBe(4000);
    expect(removed[1]!.endMs).toBe(7000);
    expect(removed[1]!.sourceInMs).toBe(7000);

    const mapped = mapTimelineToSourceMs(removed, 5000);
    expect(mapped?.sourceMs).toBe(8000);
    expect(mapSourceToTimelineMs(removed, 8000)).toBe(5000);
    expect(mapSourceToTimelineMs(removed, 5500)).toBeNull();

    const trimmed = trimVideoSegment(removed, removed[0]!.id, 500, -500);
    expect(trimmed[0]!.endMs - trimmed[0]!.startMs).toBe(3000);
    expect(trimmed[0]!.sourceInMs).toBe(500);
    expect(trimmed[1]!.startMs).toBe(3000);
  });

  it("validates and normalizes out-of-range project properties safely", () => {
    const invalid = validateProject({ id: "", name: "" });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThan(2);

    const normalized = normalizeProject({
      id: "clamp-test",
      name: "Clamp Test",
      stage: {
        aspectRatio: "16:9",
        paddingPct: 99,
        cornerRadius: 200,
        shadowStrength: 5,
        windowFrame: "macos",
        wallpaperPreset: "alpine-slate",
        motionBlurStrength: -2,
        cursorScale: 10,
        cursorVisible: true,
        clickRippleColor: "#FF4D2E",
      },
      zoomClips: [
        {
          id: "z1",
          startMs: 100,
          endMs: 1000,
          scale: 9.5,
          focusX: 2.0,
          focusY: -1.0,
          followCursor: true,
          springPreset: "smooth",
        },
      ],
    });
    expect(normalized.stage.paddingPct).toBe(24);
    expect(normalized.stage.shadowStrength).toBe(1);
    expect(normalized.stage.motionBlurStrength).toBe(0);
    expect(normalized.zoomClips[0]!.scale).toBe(3.5);
    expect(normalized.zoomClips[0]!.focusX).toBe(1);
    expect(normalized.zoomClips[0]!.focusY).toBe(0);
    expect(validateProject(normalized).valid).toBe(true);
  });
});

it("intersects silence with edits, keeps speeds and restores the persisted snapshot", () => {
  const p = createDemoProject();
  p.videoSegments = [
    { id: "fast", label: "Trimmed", startMs: 0, endMs: 1500, sourceInMs: 1000, speed: 2, muted: true },
    { id: "slow", startMs: 1500, endMs: 5500, sourceInMs: 9000, speed: 0.5, muted: false },
  ];
  p.audio.silenceRegions = [[100, 600], [1600, 2200], [2000, 2600], [9200, 9700]].map(
    ([startMs, endMs], i) => ({ id: String(i), startMs: startMs!, endMs: endMs!, enabled: true, peakDb: -60, avgDb: -70 }),
  );
  const {project, report} = toggleProjectSilenceCut(p, true);
  expect(report.savedMs).toBe(1500);
  expect(project.videoSegments.map(s => [s.startMs,s.endMs,s.sourceInMs,s.speed,s.muted])).toEqual([
    [0, 300, 1000, 2, true], [300, 1000, 2600, 2, true],
    [1000, 1400, 9000, 0.5, false], [1400, 4000, 9700, 0.5, false],
  ]);
  const again = toggleProjectSilenceCut(normalizeProject(JSON.parse(JSON.stringify(project))), true);
  expect(again.project.videoSegments).toEqual(project.videoSegments);
  const restored = toggleProjectSilenceCut(again.project, false);
  expect(restored.project.videoSegments).toEqual(p.videoSegments);
  expect(restored.project.audio.silenceCutSnapshot).toBeUndefined();
  expect(restored.report.savedMs).toBe(0);
});
