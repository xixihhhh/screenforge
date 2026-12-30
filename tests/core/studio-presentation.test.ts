import { createCanvas } from "@napi-rs/canvas";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEVICE_BEZEL_STYLES,
  MAX_TILT_PITCH_DEG,
  MAX_TILT_YAW_DEG,
  WALLPAPER_PRESETS,
  applyStudioPresentation,
  buildTilt3DMatrix,
  computeStageLayout,
  computeVelocityTilt3D,
  createDemoProject,
  evaluateCameraAt,
  evaluateCameraTimeline,
  evaluateKeystrokeEnvelope,
  generateSyntheticTestVideo,
  handleMcpRequest,
  importPageTelemetry,
  normalizeProject,
  parsePageTelemetry,
  parseShortcutString,
  probeMedia,
  projectTilt3DPoint,
  renderProjectWithFfmpeg,
  renderStageFrame,
  resolveDeviceBezel,
  runCli,
  telemetryEdits,
  type DeviceBezelStyle,
  type ScreenForgeProject,
  type WallpaperPresetId,
} from "../../src/index.js";
import { ffmpeg } from "../media-fixtures.js";

function renderToRgba(project: ScreenForgeProject, timeMs: number, width = 640, height = 360) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  const frame = evaluateCameraAt(project, timeMs);
  const layout = renderStageFrame(ctx, project, frame, width, height);
  return { buffer: Buffer.from(canvas.data()), frame, layout, width, height };
}

function countColorMatches(
  rgba: Buffer,
  width: number,
  region: { x0: number; y0: number; x1: number; y1: number },
  predicate: (r: number, g: number, b: number) => boolean,
): number {
  let count = 0;
  for (let y = Math.max(0, Math.floor(region.y0)); y < Math.floor(region.y1); y++) {
    for (let x = Math.max(0, Math.floor(region.x0)); x < Math.floor(region.x1); x++) {
      const idx = (y * width + x) * 4;
      if (predicate(rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!)) count++;
    }
  }
  return count;
}

describe("Studio Presentation Trio (Device Bezels, Velocity 3D Tilt & Keystroke HUD)", () => {
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "screenforge-presentation-"));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("renders all 4 Device Bezels distinctly, supports legacy aliases, and renders all studio wallpapers", () => {
    const base = createDemoProject();
    base.stage.tilt3dEnabled = false;
    base.stage.cursorVisible = false;
    base.webcam.enabled = false;
    base.keystrokes = [];
    base.audio.captions = [];

    const outputs = new Map<DeviceBezelStyle, ReturnType<typeof renderToRgba>>();
    for (const bezel of DEVICE_BEZEL_STYLES) {
      const styled = applyStudioPresentation(base, { bezel });
      const rendered = renderToRgba(styled, 0, 640, 360);
      outputs.set(bezel, rendered);
    }

    // All 4 bezels must produce distinct visual output
    const hashes = [...outputs.values()].map((r) => createHash("sha256").update(r.buffer).digest("hex"));
    expect(new Set(hashes).size).toBe(4);

    // 1. macos-window: red, yellow, green traffic lights inside titlebar
    const mac = outputs.get("macos-window")!;
    expect(mac.layout.titleBarH).toBeGreaterThan(8);
    const macBar = {
      x0: mac.layout.frameX,
      y0: mac.layout.frameY,
      x1: mac.layout.frameX + mac.layout.titleBarH * 3.5,
      y1: mac.layout.frameY + mac.layout.titleBarH,
    };
    const redDots = countColorMatches(mac.buffer, mac.width, macBar, (r, g, b) => r > 200 && g < 130 && b < 130);
    const yellowDots = countColorMatches(mac.buffer, mac.width, macBar, (r, g, b) => r > 200 && g > 150 && b < 90);
    const greenDots = countColorMatches(mac.buffer, mac.width, macBar, (r, g, b) => g > 165 && r < 100 && b < 110);
    expect(redDots).toBeGreaterThan(4);
    expect(yellowDots).toBeGreaterThan(4);
    expect(greenDots).toBeGreaterThan(4);

    // 2. browser-chrome: emerald HTTPS security lock icon inside address bar
    const browser = outputs.get("browser-chrome")!;
    expect(browser.layout.titleBarH).toBeGreaterThan(mac.layout.titleBarH);
    const browserBar = {
      x0: browser.layout.frameX,
      y0: browser.layout.frameY,
      x1: browser.layout.frameX + browser.layout.frameW * 0.4,
      y1: browser.layout.frameY + browser.layout.titleBarH,
    };
    const lockGreen = countColorMatches(browser.buffer, browser.width, browserBar, (r, g, b) => g > 170 && b > 120 && r < 100);
    expect(lockGreen).toBeGreaterThan(4);

    // 3. phone-frame: strict 9:16 chassis with top earpiece island and bottom home indicator
    const phone = outputs.get("phone-frame")!;
    expect(phone.layout.frameW / phone.layout.frameH).toBeCloseTo(9 / 16, 4);
    expect(phone.layout.titleBarH).toBe(0);
    const homeBarRegion = {
      x0: phone.layout.frameX + phone.layout.frameW * 0.3,
      y0: phone.layout.frameY + phone.layout.frameH - phone.layout.frameW * 0.08,
      x1: phone.layout.frameX + phone.layout.frameW * 0.7,
      y1: phone.layout.frameY + phone.layout.frameH,
    };
    const homeBright = countColorMatches(phone.buffer, phone.width, homeBarRegion, (r, g, b) => r > 150 && g > 150 && b > 160);
    expect(homeBright).toBeGreaterThan(4);

    // 4. none: frameless without titlebar
    const none = outputs.get("none")!;
    expect(none.layout.titleBarH).toBe(0);
    expect(none.layout.contentW).toBeCloseTo(none.layout.frameW, 6);

    // Legacy aliases match canonical bezels bit-for-bit
    expect(resolveDeviceBezel("macos")).toBe("macos-window");
    expect(resolveDeviceBezel("browser")).toBe("browser-chrome");
    expect(resolveDeviceBezel("phone")).toBe("phone-frame");
    expect(renderToRgba(applyStudioPresentation(base, { bezel: "macos" }), 0).buffer.equals(mac.buffer)).toBe(true);
    expect(renderToRgba(applyStudioPresentation(base, { bezel: "browser" }), 0).buffer.equals(browser.buffer)).toBe(true);
    expect(renderToRgba(applyStudioPresentation(base, { bezel: "phone" }), 0).buffer.equals(phone.buffer)).toBe(true);

    // Every built-in gradient & solid wallpaper preset renders cleanly and distinctly
    const builtinWallpapers = (Object.keys(WALLPAPER_PRESETS) as WallpaperPresetId[]).filter((id) => id !== "custom");
    expect(builtinWallpapers.length).toBeGreaterThanOrEqual(11);
    const cornerSamples = new Set<string>();
    for (const wp of builtinWallpapers) {
      const p = applyStudioPresentation(base, { wallpaperPreset: wp, bezel: "macos-window" });
      const { buffer } = renderToRgba(p, 0, 160, 90);
      cornerSamples.add(`${buffer[0]},${buffer[1]},${buffer[2]}`);
    }
    expect(cornerSamples.size).toBeGreaterThanOrEqual(9);
  });

  it("enforces strict deterministic 3D perspective matrix bounds and zero jitter across edge inputs", () => {
    // 1. At rest / disabled / zero strength -> exact identity
    for (const state of [
      computeVelocityTilt3D(0, 0, 0, 1, true),
      computeVelocityTilt3D(25, -25, 10, 0, true),
      computeVelocityTilt3D(25, -25, 10, 1, false),
    ]) {
      expect(state.pitchDeg).toBe(0);
      expect(state.yawDeg).toBe(0);
      expect(state.specularStrength).toBe(0);
      expect(state.matrix.fitScale).toBe(1);
      expect(state.matrix.homography).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    }

    // 2. Extreme & non-finite velocity boundaries never exceed MAX angles or create singular matrices
    const extremes: Array<[number, number, number]> = [
      [1e6, 1e6, 1e6],
      [-1e6, -1e6, -1e6],
      [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      [0.8, -0.6, 1.5],
      [-1.2, 0.9, -2.0],
    ];
    for (const [vx, vy, sv] of extremes) {
      const res = computeVelocityTilt3D(vx, vy, sv, 1.0, true);
      expect(Math.abs(res.pitchDeg)).toBeLessThanOrEqual(MAX_TILT_PITCH_DEG + 1e-12);
      expect(Math.abs(res.yawDeg)).toBeLessThanOrEqual(MAX_TILT_YAW_DEG + 1e-12);
      expect(res.specularStrength).toBeGreaterThanOrEqual(0);
      expect(res.specularStrength).toBeLessThanOrEqual(1);
      expect(res.matrix.fitScale).toBeGreaterThan(0.8);
      expect(res.matrix.fitScale).toBeLessThanOrEqual(1);
      expect(res.matrix.homography.every(Number.isFinite)).toBe(true);
      // Determinant of upper-left 2x2 cos(yaw)*cos(pitch) stays strictly positive and well-conditioned
      const det = res.matrix.homography[0] * res.matrix.homography[4] - res.matrix.homography[1] * res.matrix.homography[3];
      expect(det).toBeGreaterThan(0.95);
      for (const corner of Object.values(res.matrix.corners)) {
        expect(Number.isFinite(corner.x)).toBe(true);
        expect(Number.isFinite(corner.y)).toBe(true);
        expect(corner.w).toBeGreaterThanOrEqual(0.5);
        expect(Math.abs(corner.x * res.matrix.fitScale)).toBeLessThanOrEqual(1 + 1e-9);
        expect(Math.abs(corner.y * res.matrix.fitScale)).toBeLessThanOrEqual(1 + 1e-9);
      }
    }

    // 3. True perspective foreshortening: positive yaw changes left vs right vertical edge lengths
    const yawMat = buildTilt3DMatrix(0, MAX_TILT_YAW_DEG);
    const leftEdgeH = yawMat.corners.bottomLeft.y - yawMat.corners.topLeft.y;
    const rightEdgeH = yawMat.corners.bottomRight.y - yawMat.corners.topRight.y;
    expect(Math.abs(leftEdgeH - rightEdgeH)).toBeGreaterThan(0.1);

    const pt = projectTilt3DPoint(1, 1, 0.1, 0.12);
    expect(pt.w).toBeGreaterThan(0.5);

    // 4. Frame-rate independence & visual rendering diff during active spring pan
    const demo = createDemoProject();
    const tilted = applyStudioPresentation(demo, { tilt3dEnabled: true, tilt3dStrength: 0.9, bezel: "macos-window" });
    const flat = applyStudioPresentation(demo, { tilt3dEnabled: false, bezel: "macos-window" });
    const frames30 = evaluateCameraTimeline(tilted, 30);
    const frames60 = evaluateCameraTimeline(tilted, 60);

    // Peak velocity occurs during first zoom entry; verify FPS independence at exact 2500ms (30fps idx 75, 60fps idx 150)
    expect(frames30[75]!.tilt3d.yawDeg).toBeCloseTo(frames60[150]!.tilt3d.yawDeg, 3);
    expect(frames30[75]!.tilt3d.pitchDeg).toBeCloseTo(frames60[150]!.tilt3d.pitchDeg, 3);

    // Find frame with largest tilt during demo pan and verify rendered pixels differ deterministically
    const peakFrame = frames60.reduce((best, f) =>
      Math.hypot(f.tilt3d.yawDeg, f.tilt3d.pitchDeg) > Math.hypot(best.tilt3d.yawDeg, best.tilt3d.pitchDeg) ? f : best,
    );
    expect(Math.hypot(peakFrame.tilt3d.yawDeg, peakFrame.tilt3d.pitchDeg)).toBeGreaterThan(0.5);

    const rTiltA = renderToRgba(tilted, peakFrame.timelineMs, 480, 270);
    const rTiltB = renderToRgba(tilted, peakFrame.timelineMs, 480, 270);
    const rFlat = renderToRgba(flat, peakFrame.timelineMs, 480, 270);
    expect(rTiltA.buffer.equals(rTiltB.buffer)).toBe(true);
    expect(rTiltA.buffer.equals(rFlat.buffer)).toBe(false);
  });

  it("evaluates smooth keystroke HUD fade-in/hold/fade-out envelopes and positions across bottom-left/center/right", () => {
    const clip = { startMs: 1000, endMs: 2200 };
    expect(evaluateKeystrokeEnvelope(clip, 999, 180)).toMatchObject({ visible: false, opacity: 0, phase: "hidden" });
    expect(evaluateKeystrokeEnvelope(clip, 2201, 180)).toMatchObject({ visible: false, opacity: 0, phase: "hidden" });

    // Monotonic fade-in
    const in1 = evaluateKeystrokeEnvelope(clip, 1045, 180);
    const in2 = evaluateKeystrokeEnvelope(clip, 1090, 180);
    const in3 = evaluateKeystrokeEnvelope(clip, 1135, 180);
    expect(in1.phase).toBe("fade-in");
    expect(in2.opacity).toBeGreaterThan(in1.opacity);
    expect(in3.opacity).toBeGreaterThan(in2.opacity);
    expect(in3.opacity).toBeLessThan(1);

    // Steady hold
    const hold = evaluateKeystrokeEnvelope(clip, 1600, 180);
    expect(hold).toEqual({ visible: true, opacity: 1, offsetYNorm: 0, scale: 1, phase: "hold" });

    // Monotonic fade-out
    const out1 = evaluateKeystrokeEnvelope(clip, 2065, 180);
    const out2 = evaluateKeystrokeEnvelope(clip, 2110, 180);
    const out3 = evaluateKeystrokeEnvelope(clip, 2155, 180);
    expect(out1.phase).toBe("fade-out");
    expect(out2.opacity).toBeLessThan(out1.opacity);
    expect(out3.opacity).toBeLessThan(out2.opacity);
    expect(out3.opacity).toBeGreaterThan(0);

    // Short clip safely caps effective fade <= 45% duration so midpoint still reaches full opacity
    const shortMid = evaluateKeystrokeEnvelope({ startMs: 500, endMs: 700 }, 600, 180);
    expect(shortMid.opacity).toBe(1);
    expect(shortMid.phase).toBe("hold");

    // Visual placement test across bottom-left / bottom-center / bottom-right + toggle off
    const base = normalizeProject({
      id: "hud-pos",
      name: "HUD Pos",
      source: { width: 640, height: 360, fps: 30, durationMs: 3000, syntheticDemo: false },
      stage: {
        aspectRatio: "16:9",
        paddingPct: 8,
        cornerRadius: 12,
        shadowStrength: 0,
        windowFrame: "none",
        wallpaperPreset: "solid-graphite",
        motionBlurStrength: 0,
        tilt3dEnabled: false,
        cursorScale: 1,
        cursorVisible: false,
        clickRippleColor: "#FF4D2E",
      },
      webcam: { enabled: false, corner: "bottom-right", shape: "circle", sizePct: 14, shrinkOnZoom: false },
      keystrokes: [
        { id: "k1", startMs: 500, endMs: 2000, keys: ["⇧", "⌘", "P"], label: "⇧ ⌘ P", position: "bottom-center" },
      ],
    });

    const isAmber = (r: number, g: number, b: number) => r > 180 && g > 120 && b < 110;
    const thirds = {
      "bottom-left": { x0: 0, y0: 250, x1: 215, y1: 360 },
      "bottom-center": { x0: 215, y0: 250, x1: 425, y1: 360 },
      "bottom-right": { x0: 425, y0: 250, x1: 640, y1: 360 },
    } as const;

    for (const pos of ["bottom-left", "bottom-center", "bottom-right"] as const) {
      const styled = applyStudioPresentation(base, { keystrokePosition: pos, keystrokeEnabled: true });
      const { buffer, width } = renderToRgba(styled, 1200, 640, 360);
      expect(countColorMatches(buffer, width, thirds[pos], isAmber), pos).toBeGreaterThan(20);
    }

    const hidden = applyStudioPresentation(base, { keystrokeEnabled: false });
    const hiddenRender = renderToRgba(hidden, 1200, 640, 360);
    expect(countColorMatches(hiddenRender.buffer, 640, { x0: 0, y0: 250, x1: 640, y1: 360 }, isAmber)).toBe(0);
  });

  it("imports timestamped keystrokes (⌘K, ⇧⌘P, Enter) via telemetry/import.ts while stripping plain text & secrets", () => {
    expect(parseShortcutString("⌘K")).toEqual(["⌘", "K"]);
    expect(parseShortcutString("⇧⌘P")).toEqual(["⇧", "⌘", "P"]);
    expect(parseShortcutString("Ctrl+Shift+P")).toEqual(["⌃", "⇧", "P"]);
    expect(parseShortcutString("Enter")).toEqual(["↵"]);
    expect(parseShortcutString("my-secret-password")).toBeNull();
    expect(parseShortcutString("a")).toBeNull();

    const payload = {
      format: "sforge-telemetry",
      version: "1.0",
      sourceWidth: 1920,
      sourceHeight: 1080,
      durationMs: 8000,
      events: [
        { kind: "click", tMs: 900, x: 0.4, y: 0.35 },
        { kind: "keydown", tMs: 1100, key: "k", modifiers: ["Meta"] },
      ],
      keystrokes: [
        { tMs: 2600, shortcut: "⇧⌘P", durationMs: 1400 },
        { tMs: 4500, key: "Enter", position: "bottom-right" },
        { tMs: 5000, shortcut: "secret-password-text" },
        { tMs: 5200, key: "p" },
      ],
    };

    const parsed = parsePageTelemetry(payload);
    expect(parsed.keystrokes).toHaveLength(2);
    expect(JSON.stringify(parsed)).not.toContain("secret-password-text");

    const edits = telemetryEdits(payload, 8000, 100, {
      keystrokePosition: "bottom-left",
      keystrokeDisplayMs: 1800,
    });
    expect(edits.keystrokes.map((k) => k.keys)).toEqual([
      ["⌘", "K"],
      ["⇧", "⌘", "P"],
      ["↵"],
    ]);
    expect(edits.keystrokes[0]!.startMs).toBe(1200);
    expect(edits.keystrokes[0]!.endMs).toBe(2700 - 40); // cleanly trimmed before 2700ms next badge
    expect(edits.keystrokes.every((k) => k.position === "bottom-left")).toBe(true);

    const project = applyStudioPresentation(createDemoProject(), {
      keystrokePosition: "bottom-right",
      keystrokeDisplayMs: 1100,
    });
    const imported = importPageTelemetry(project, payload, 0);
    expect(imported.keystrokes.map((k) => k.keys)).toEqual([
      ["⌘", "K"],
      ["⇧", "⌘", "P"],
      ["↵"],
    ]);
    expect(imported.keystrokes[0]!.position).toBe("bottom-right");
    expect(imported.keystrokes[0]!.endMs - imported.keystrokes[0]!.startMs).toBe(1100);
  });

  it("keeps CLI `present` and MCP `set_studio_presentation` behavior 100% consistent and fails closed on invalid input", async () => {
    const base = createDemoProject();
    const inPath = join(workDir, "in.sforge.json");
    const cliOutPath = join(workDir, "cli-out.sforge.json");
    const mcpOutPath = join(workDir, "mcp-out.sforge.json");
    writeFileSync(inPath, JSON.stringify(base));

    const cliCode = await runCli(
      [
        "present",
        inPath,
        "-o",
        cliOutPath,
        "--bezel",
        "phone-frame",
        "--wallpaper",
        "sunset-clay",
        "--tilt-3d",
        "on",
        "--tilt-strength",
        "0.65",
        "--keystroke-hud",
        "on",
        "--keystroke-position",
        "bottom-left",
        "--keystroke-duration",
        "1400",
        "--keystroke-fade",
        "200",
      ],
      { stdout: () => {}, stderr: () => {} },
    );
    expect(cliCode).toBe(0);

    const mcpRes = await handleMcpRequest({
      jsonrpc: "2.0",
      id: "pres-1",
      method: "tools/call",
      params: {
        name: "set_studio_presentation",
        arguments: {
          projectPath: inPath,
          outputPath: mcpOutPath,
          bezel: "phone-frame",
          wallpaperPreset: "sunset-clay",
          tilt3dEnabled: true,
          tilt3dStrength: 0.65,
          keystrokeEnabled: true,
          keystrokePosition: "bottom-left",
          keystrokeDisplayMs: 1400,
          keystrokeFadeMs: 200,
        },
      },
    });
    const mcpBody = mcpRes?.result as { isError: boolean };
    expect(mcpBody.isError).toBe(false);

    const cliProj = JSON.parse(readFileSync(cliOutPath, "utf8")) as ScreenForgeProject;
    const mcpProj = JSON.parse(readFileSync(mcpOutPath, "utf8")) as ScreenForgeProject;
    expect(cliProj.stage).toEqual(mcpProj.stage);
    expect(cliProj.keystrokes).toEqual(mcpProj.keystrokes);
    expect(cliProj.stage.windowFrame).toBe("phone-frame");
    expect(cliProj.stage.wallpaperPreset).toBe("sunset-clay");
    expect(cliProj.stage.tilt3dEnabled).toBe(true);
    expect(cliProj.stage.tilt3dStrength).toBe(0.65);
    expect(cliProj.stage.keystrokeHud).toEqual({
      enabled: true,
      position: "bottom-left",
      displayMs: 1400,
      fadeMs: 200,
    });

    // Invalid bezel fails closed in CLI and MCP
    const badCli = await runCli(["present", inPath, "-o", cliOutPath, "--bezel", "crt-tv"], {
      stdout: () => {},
      stderr: () => {},
    });
    expect(badCli).toBe(1);
    const badMcp = await handleMcpRequest({
      jsonrpc: "2.0",
      id: "pres-bad",
      method: "tools/call",
      params: { name: "set_studio_presentation", arguments: { projectPath: inPath, bezel: "crt-tv" } },
    });
    expect((badMcp?.result as { isError: boolean }).isError).toBe(true);
  });

  it("exports a real FFmpeg MP4 with macOS bezel + velocity 3D tilt + Keystroke HUD and verifies frames via ffprobe", async () => {
    const srcMp4 = join(workDir, "studio-source.mp4");
    await generateSyntheticTestVideo(srcMp4, {
      width: 640,
      height: 360,
      fps: 24,
      durationSec: 2.0,
      withAudio: false,
    });

    let project = normalizeProject({
      id: "studio-trio-export",
      name: "Studio Trio Export",
      source: { videoPath: srcMp4, width: 640, height: 360, fps: 24, durationMs: 2000, syntheticDemo: false },
      videoSegments: [{ id: "s1", startMs: 0, endMs: 2000, sourceInMs: 0, muted: false, speed: 1 }],
      zoomClips: [
        {
          id: "z-pan",
          startMs: 200,
          endMs: 1600,
          scale: 2.1,
          focusX: 0.78,
          focusY: 0.3,
          followCursor: false,
          springPreset: "snappy",
        },
      ],
      keystrokes: [
        { id: "k1", startMs: 250, endMs: 1750, keys: ["⌘", "K"], label: "⌘ K", position: "bottom-right" },
      ],
    });
    project = applyStudioPresentation(project, {
      bezel: "macos-window",
      wallpaperPreset: "alpine-slate",
      tilt3dEnabled: true,
      tilt3dStrength: 0.75,
      keystrokeEnabled: true,
      keystrokePosition: "bottom-right",
      keystrokeDisplayMs: 1500,
    });
    project.webcam.enabled = false;

    const outMp4 = join(workDir, "studio-trio-export.mp4");
    const result = await renderProjectWithFfmpeg(project, {
      preset: "1080p",
      fps: 24,
      encoder: "software",
      outputPath: outMp4,
    });

    expect(existsSync(outMp4)).toBe(true);
    expect(result.bytesWritten).toBeGreaterThan(5000);
    const probe = await probeMedia(outMp4);
    expect(probe?.hasVideo).toBe(true);
    expect(probe?.width).toBe(1920);
    expect(probe?.height).toBe(1080);
    expect(probe?.videoCodec).toBe("h264");
    expect(Math.round((probe?.durationSec ?? 0) * 24)).toBe(48);

    // Decode mid-motion frame (#18 at ~750ms) and verify non-black content & native bottom-right keystroke HUD pixels
    const rawRgb = ffmpeg(
      "-i",
      outMp4,
      "-vf",
      "select=eq(n\\,18),scale=480:270,format=rgb24",
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "pipe:1",
    );
    expect(rawRgb.length).toBe(480 * 270 * 3);
    let nonBlack = 0;
    for (let i = 0; i < rawRgb.length; i += 3) {
      if (rawRgb[i]! > 20 || rawRgb[i + 1]! > 20 || rawRgb[i + 2]! > 20) nonBlack++;
    }
    expect(nonBlack).toBeGreaterThan(480 * 270 * 0.5);

    // Native 1:1 crop of the bottom-right HUD area (no downscale blur)
    const hudCrop = ffmpeg(
      "-i",
      outMp4,
      "-vf",
      "select=eq(n\\,18),crop=480:200:1440:880,format=rgb24",
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "pipe:1",
    );
    expect(hudCrop.length).toBe(480 * 200 * 3);
    let hudAmber = 0;
    for (let i = 0; i < hudCrop.length; i += 3) {
      const r = hudCrop[i]!;
      const g = hudCrop[i + 1]!;
      const b = hudCrop[i + 2]!;
      if (r > 180 && g > 120 && b < 110) hudAmber++;
    }
    expect(hudAmber).toBeGreaterThan(40);
  }, 60_000);
});
