import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDemoProject, getTimelineDurationMs } from "../../src/browser-engine.js";
import { computeStageLayout } from "../../web/src/canvas/stage-renderer.js";
import { MESSAGES, formatTimecode } from "../../web/src/i18n.js";
import {
  MAX_HISTORY,
  addCalloutAtPlayhead,
  addZoomClipAtPlayhead,
  commitProjectEdit,
  createHistoryState,
  deleteKeystrokeClip,
  deleteSegmentById,
  deleteZoomClip,
  redoHistory,
  rerunAutoZoomEdit,
  setSegmentSpeed,
  splitAtPlayhead,
  toggleSilenceCutEdit,
  trimSegmentById,
  undoHistory,
  updateStageStyle,
  updateWebcamTrack,
  updateZoomClip,
} from "../../web/src/lib/editor-state.js";

describe("ScreenForge Studio NLE Editor State", () => {
  it("supports multi-step undo/redo history and bounds history stack", () => {
    let state = createHistoryState(createDemoProject());
    expect(state.past).toHaveLength(0);
    expect(state.future).toHaveLength(0);

    state = commitProjectEdit(state, (p) => updateStageStyle(p, { paddingPct: 14 }));
    state = commitProjectEdit(state, (p) => updateStageStyle(p, { cornerRadius: 24 }));
    expect(state.present.stage.paddingPct).toBe(14);
    expect(state.present.stage.cornerRadius).toBe(24);
    expect(state.past).toHaveLength(2);

    state = undoHistory(state);
    expect(state.present.stage.cornerRadius).toBe(16);
    expect(state.future).toHaveLength(1);

    state = redoHistory(state);
    expect(state.present.stage.cornerRadius).toBe(24);
    expect(state.future).toHaveLength(0);

    for (let i = 0; i < MAX_HISTORY + 15; i++) {
      state = commitProjectEdit(state, (p) => updateStageStyle(p, { paddingPct: i % 20 }));
    }
    expect(state.past.length).toBeLessThanOrEqual(MAX_HISTORY);
  });

  it("adds, updates, and deletes zoom clips with clamping", () => {
    const demo = createDemoProject();
    const beforeCount = demo.zoomClips.length;
    const { project: withZoom, createdId } = addZoomClipAtPlayhead(demo, 4500, {
      scale: 2.4,
      springPreset: "cinematic",
    });
    expect(withZoom.zoomClips.length).toBe(beforeCount + 1);

    const updated = updateZoomClip(withZoom, createdId, {
      scale: 5.0, // clamps to 3.5
      focusX: 1.4, // clamps to 1
      focusY: -0.2, // clamps to 0
    });
    const found = updated.zoomClips.find((z) => z.id === createdId);
    expect(found?.scale).toBe(3.5);
    expect(found?.focusX).toBe(1);
    expect(found?.focusY).toBe(0);

    const removed = deleteZoomClip(updated, createdId);
    expect(removed.zoomClips.length).toBe(beforeCount);
  });

  it("splits, trims, speeds, and deletes video segments + toggles Auto Silence Cut", () => {
    const demo = createDemoProject();
    expect(demo.videoSegments).toHaveLength(1);

    const split = splitAtPlayhead(demo, 6000);
    expect(split.videoSegments).toHaveLength(2);

    const sped = setSegmentSpeed(split, split.videoSegments[0]!.id, 2);
    expect(getTimelineDurationMs(sped)).toBeLessThan(getTimelineDurationMs(split));

    const trimmed = trimSegmentById(split, split.videoSegments[0]!.id, 0, -500);
    expect(getTimelineDurationMs(trimmed)).toBe(getTimelineDurationMs(split) - 500);

    const deleted = deleteSegmentById(split, split.videoSegments[1]!.id);
    expect(deleted.videoSegments).toHaveLength(1);

    const cutOn = toggleSilenceCutEdit(demo);
    expect(cutOn.audio.silenceCutEnabled).toBe(true);
    expect(cutOn.videoSegments.length).toBeGreaterThan(1);
    expect(getTimelineDurationMs(cutOn)).toBeLessThan(demo.source.durationMs);

    const cutOff = toggleSilenceCutEdit(cutOn);
    expect(cutOff.audio.silenceCutEnabled).toBe(false);
    expect(getTimelineDurationMs(cutOff)).toBe(demo.source.durationMs);
  });

  it("updates webcam PiP, keystroke callouts, and re-runs auto-zoom cleanly", () => {
    const demo = createDemoProject();
    const pipUpdated = updateWebcamTrack(demo, { corner: "top-left", shape: "circle", sizePct: 22 });
    expect(pipUpdated.webcam.corner).toBe("top-left");
    expect(pipUpdated.webcam.shape).toBe("circle");

    const withCallout = addCalloutAtPlayhead(pipUpdated, 1200, ["⌘", "S"], "Save");
    expect(withCallout.keystrokes.length).toBe(demo.keystrokes.length + 1);
    const addedId = withCallout.keystrokes.find((k) => k.label === "Save")?.id;
    expect(addedId).toBeTruthy();

    const afterDelete = deleteKeystrokeClip(withCallout, addedId!);
    expect(afterDelete.keystrokes.length).toBe(demo.keystrokes.length);

    const rerun = rerunAutoZoomEdit({ ...demo, zoomClips: [] });
    expect(rerun.zoomClips.length).toBeGreaterThan(0);
  });
});

describe("Cinema Stage Geometry & Bilingual i18n", () => {
  it("computes crisp centered stage layout across all aspect ratios and window bezels", () => {
    const demo = createDemoProject();
    for (const ratio of ["16:9", "9:16", "1:1", "4:3"] as const) {
      const proj = updateStageStyle(demo, { aspectRatio: ratio, windowFrame: "macos" });
      const layout = computeStageLayout(proj, 1280, 720);
      expect(layout.frameW).toBeGreaterThan(100);
      expect(layout.frameH).toBeGreaterThan(100);
      expect(layout.frameX).toBeGreaterThanOrEqual(0);
      expect(layout.frameY).toBeGreaterThanOrEqual(0);
      expect(layout.frameX + layout.frameW).toBeLessThanOrEqual(1280.5);
      expect(layout.frameY + layout.frameH).toBeLessThanOrEqual(720.5);
      expect(layout.titleBarH).toBeGreaterThan(0);
    }

    const frameless = updateStageStyle(demo, { windowFrame: "none", paddingPct: 0 });
    const fullLayout = computeStageLayout(frameless, 1280, 720);
    expect(fullLayout.titleBarH).toBe(0);
    expect(fullLayout.contentW).toBeCloseTo(1280, 0);
  });

  it("applies studio presentation edits consistently for bezels, 3D tilt, and keystroke HUD", () => {
    const demo = createDemoProject();
    const styled = updateStageStyle(demo, {
      windowFrame: "browser-chrome",
      windowUrl: "https://app.screenforge.dev",
      tilt3dEnabled: true,
      tilt3dStrength: 0.75,
    });
    expect(styled.stage.windowFrame).toBe("browser-chrome");
    expect(styled.stage.tilt3dStrength).toBe(0.75);
    expect(computeStageLayout(styled, 1280, 720).titleBarH).toBeGreaterThan(0);

    const phone = updateStageStyle(demo, { windowFrame: "phone-frame" });
    const phoneLayout = computeStageLayout(phone, 1280, 720);
    expect(phoneLayout.frameW / phoneLayout.frameH).toBeCloseTo(9 / 16, 4);
  });

  it("maintains exact key parity between English and Chinese locales and formats timecodes", () => {
    const enKeys = Object.keys(MESSAGES.en).sort();
    const zhKeys = Object.keys(MESSAGES.zh).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const k of enKeys) {
      expect(MESSAGES.en[k as keyof typeof MESSAGES.en].length).toBeGreaterThan(0);
      expect(MESSAGES.zh[k as keyof typeof MESSAGES.zh].length).toBeGreaterThan(0);
    }
    expect(formatTimecode(0)).toBe("00:00.00");
    expect(formatTimecode(2650)).toBe("00:02.65");
    expect(formatTimecode(75430)).toBe("01:15.43");
  });
});

describe("PWA Build Artifacts Integrity", () => {
  const docsDir = resolve(process.cwd(), "docs");

  it("verifies built docs/ PWA shell, sw.js precache completeness, manifest file_handlers & zero bare npx", () => {
    if (!existsSync(resolve(docsDir, "index.html"))) {
      // Skipped only before build:web runs; CI always builds before test
      return;
    }
    const indexHtml = readFileSync(resolve(docsDir, "index.html"), "utf8");
    const swJs = readFileSync(resolve(docsDir, "sw.js"), "utf8");
    const manifest = JSON.parse(readFileSync(resolve(docsDir, "manifest.webmanifest"), "utf8"));
    const health = JSON.parse(readFileSync(resolve(docsDir, "api/health"), "utf8"));
    const llmsTxt = readFileSync(resolve(docsDir, "llms.txt"), "utf8");

    expect(indexHtml).toContain('<link rel="canonical" href="https://xixihhhh.github.io/screenforge/"');
    expect(swJs).toContain('k.startsWith("screenforge-pwa-") && k !== CACHE_NAME');
    expect(swJs).toContain("url.href.startsWith(self.registration.scope)");

    // Every built JS/CSS asset in index.html must be precached in sw.js
    const assetRefs = [...indexHtml.matchAll(/(?:src|href)=["'](\.\/assets\/[^"']+)["']/g)].map(
      (m) => m[1]!,
    );
    expect(assetRefs.length).toBeGreaterThan(0);
    for (const ref of assetRefs) {
      expect(swJs).toContain(ref);
    }

    // Strict offline 503 non-nav handling + navigate-only HTML fallback
    expect(swJs).toContain('request.mode === "navigate"');
    expect(swJs).toContain("status: 503");

    // Manifest file_handlers
    expect(manifest.file_handlers?.[0]?.accept?.["application/json"]).toContain(".sforge.json");
    expect(manifest.file_handlers?.[0]?.accept?.["video/mp4"]).toContain(".mp4");
    expect(manifest.file_handlers?.[0]?.accept?.["video/webm"]).toContain(".webm");

    // Browser-offline health stub
    expect(health.mode).toBe("browser-offline");

    // SEO & discovery artifacts
    expect(existsSync(resolve(docsDir, "404.html"))).toBe(true);
    expect(existsSync(resolve(docsDir, "robots.txt"))).toBe(true);
    expect(existsSync(resolve(docsDir, "sitemap.xml"))).toBe(true);
    expect(existsSync(resolve(docsDir, "favicon.svg"))).toBe(true);

    // Zero bare npx in llms.txt
    expect(llmsTxt).not.toMatch(/\bnpx\s+(?:-y\s+)?screenforge\b/);
    expect(llmsTxt).toContain("npx -y --package https://github.com/xixihhhh/screenforge/releases/download/");
  });
});
