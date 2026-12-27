import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudioServer } from "../../src/index.js";
import { audioStats, ffmpeg, frameHashes, measuredFrames, redBlueClip } from "../media-fixtures.js";

const port = Number(process.env.SCREENFORGE_TEST_PORT ?? 4282);
const workDir = mkdtempSync(join(tmpdir(), "screenforge-chrome-"));
const recording = redBlueClip(workDir);
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({
    channel: "chrome", headless: true,
    args: ["--use-mock-keychain", "--disable-background-networking", "--no-first-run", "--disable-sync",
      // Use software compositing for headless macOS runners without a display.
      ...(process.platform === "darwin" ? ["--disable-gpu"] : [])],
  });
});
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

async function open(url: string) {
  const errors: string[] = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, locale: "en-US" });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.goto(url);
  await page.getByTestId("open-capture-btn").waitFor();
  return { page, errors };
}

async function importRecording(page: Page) {
  await page.getByTestId("open-capture-btn").click();
  await page.getByText("Import Local Media").click();
  await page.locator("#sf-video-import").setInputFiles(recording);
  await page.locator(".modal-card").waitFor({ state: "detached" });
  await page.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 2);
}

async function verifyWebM(page: Page, name: string) {
  await page.getByTestId("open-export-btn").click();
  const file = join(workDir, name + ".webm");
  const download = page.waitForEvent("download", { timeout: 60000 });
  await page.getByTestId("export-webm-btn").click();
  await (await download).saveAs(file);
  const frames = measuredFrames(file);
  const audio = audioStats(file);
  const blue = frames.findIndex((rgb) => rgb[2]! > 200);
  console.log("Chrome WebM", { name, frames: frames.length, blue, ...audio });
  expect(frames).toHaveLength(120);
  expect(frames[10]![0]).toBeGreaterThan(200);
  expect(blue).toBe(60);
  expect(frames[110]![2]).toBeGreaterThan(200);
  expect(audio.rms).toBeGreaterThan(-35);
  expect(audio.hz).toBeCloseTo(440, -1);
  expect(audio.duration).toBeCloseTo(4, 1);
}

async function checkLayout(page: Page) {
  for (const width of [1440, 1200, 1024, 900, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const result = await page.evaluate(() => {
      const root = document.documentElement;
      const header = document.querySelector(".topbar")!;
      const right = document.querySelector('[data-testid="open-export-btn"]')!.getBoundingClientRect().right;
      return { body: root.scrollWidth - innerWidth, header: header.scrollWidth - header.clientWidth, right: right - innerWidth };
    });
    expect(result.body, `body overflow at ${width}`).toBeLessThanOrEqual(0);
    expect(result.header, `header overflow at ${width}`).toBeLessThanOrEqual(1);
    expect(result.right, `export action clipped at ${width}`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1440, height: 920 });
}

describe("Installed Chrome", () => {
  it("records only shortcuts outside the recorder and editable fields", async () => {
    const studio = await startStudioServer({
      port, staticDir: resolve("docs"), dbPath: join(workDir, "private/projects.sqlite"),
      renderOutputDir: join(workDir, "private/renders"),
    });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();
      await page.evaluate(() => {
        Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", { value: async () => {
          const c = document.createElement("canvas");
          c.width = 320; c.height = 180;
          const ctx = c.getContext("2d")!;
          let n = 0;
          setInterval(() => { ctx.fillStyle = n++ % 2 ? "red" : "blue"; ctx.fillRect(0, 0, 320, 180); }, 60);
          return c.captureStream(15);
        } });
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => { throw new Error("Synthetic screen only"); } });
      });
      await page.getByTestId("open-capture-btn").click();
      await page.getByText("Start Screen Capture").click();
      const stop = page.getByText("Stop & Load Timeline");
      await stop.waitFor();
      await page.keyboard.type("a9@x.io!");
      await page.keyboard.press("Shift+P");
      await page.keyboard.press("Control+k");
      await page.evaluate(() => {
        const input = document.createElement("input");
        input.type = "password";
        document.body.append(input);
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true, bubbles: true }));
        input.remove();
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, isComposing: true, bubbles: true }));
      });
      await stop.hover();
      await page.waitForTimeout(950);
      await stop.click();
      await page.locator(".modal-card").waitFor({ state: "detached" });
      const id = await page.locator(".project-select").inputValue();
      const saved = studio.store.getProject(id)!;
      expect(saved.cursorTrack.events).toEqual([{ kind: "keydown", key: "k", modifiers: ["Ctrl"], tMs: expect.any(Number) }]);
      expect(saved.keystrokes.map(k => k.keys)).toEqual([["⌃", "K"]]);
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

  it("draws in source space, persists the selection and bakes timed masks into WebM before trails", async () => {
    const studio = await startStudioServer({
      port, staticDir: resolve("docs"), dbPath: join(workDir, "masks/projects.sqlite"),
      renderOutputDir: join(workDir, "masks/renders"),
    });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();
      await importRecording(page);
      await page.getByTestId("draw-mask").click();
      const rect = (await page.getByTestId("mask-selection").boundingBox())!;
      await page.mouse.move(rect.x + rect.width * 0.3, rect.y + rect.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(rect.x + rect.width * 0.7, rect.y + rect.height * 0.7, { steps: 5 });
      const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/api/projects/"));
      await page.mouse.up();
      await page.locator(".mask-row").waitFor();
      await saved;
      const id = await page.locator(".project-select").inputValue();
      const mask = studio.store.getProject(id)!.redactionMasks![0]!;
      expect(mask.x).toBeCloseTo(0.3, 2);
      expect(mask.width).toBeCloseTo(0.4, 2);
      await page.reload();
      await page.locator(".mask-row").waitFor();
      await page.waitForFunction(() => {
        const c = document.querySelector("canvas.stage-canvas") as HTMLCanvasElement;
        const pixel = c.getContext("2d")!.getImageData(c.width / 2, c.height / 2, 1, 1).data;
        return pixel[0] === 0 && pixel[1] === 0 && pixel[2] === 0 && pixel[3] === 255;
      });
      await page.goto("about:blank");
      const outputs: string[][] = [];
      const originals: string[][] = [];
      for (const [index, color] of ["0xff00ff", "0x00ff00"].entries()) {
        const file = join(workDir, `field-${index}.mp4`);
        ffmpeg("-f", "lavfi", "-i",
          `color=0x778899:s=320x180:r=30:d=1.2,drawbox=x=120:y=72:w=80:h=36:color=${color}:t=fill:enable='between(n,6,20)'`,
          "-an", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "0", "-threads", "1", file);
        originals.push(frameHashes(file));
        const projectId = `mask-${index}`;
        const copy = { ...studio.store.getProject(id)!, id: projectId, name: projectId, redactionMasks: [],
          updatedAt: new Date().toISOString() };
        studio.store.saveProject(copy);
        const response = await fetch(studio.baseUrl + "/api/projects/" + projectId + "/media?kind=video",
          { method: "POST", headers: { "Content-Type": "video/mp4" }, body: readFileSync(file) });
        expect(response.status).toBe(201);
        const bound = studio.store.getProject(projectId)!;
        bound.redactionMasks = [{ ...mask, startMs: 200, endMs: 700 }];
        Object.assign(bound.videoSegments[0]!, { speed: 1.5, sourceInMs: 10, endMs: 760 });
        bound.stage.motionBlurStrength = 1;
        bound.stage.cursorVisible = false;
        bound.zoomClips = [{ id: "whip", focusX: 0.65, focusY: 0.45, scale: 2.3, startMs: 50, endMs: 880,
          springPreset: "snappy", followCursor: false }];
        studio.store.saveProject(bound);
        await page.goto(studio.baseUrl);
        await page.waitForFunction((target) => document.querySelector<HTMLSelectElement>(".project-select")?.value === target &&
          (document.querySelector("video")?.readyState ?? 0) >= 2, projectId);
        await page.getByTestId("open-export-btn").click();
        await page.getByTestId("mask-export-note").waitFor();
        const download = page.waitForEvent("download", { timeout: 30000 });
        await page.getByTestId("export-webm-btn").click();
        const output = join(workDir, `hidden-${index}.webm`);
        await (await download).saveAs(output);
        outputs.push(frameHashes(output));
        await page.goto("about:blank");
      }
      expect(originals[0]).not.toEqual(originals[1]);
      expect(outputs[0]).toHaveLength(23);
      expect(outputs[0]).toEqual(outputs[1]);
      expect(new Set(outputs[0]).size).toBeGreaterThan(2);
      console.log("Timed WebM masks: equal decoded frames", outputs[0]!.length);
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

  it("imports, reloads, renders both outputs, then relinks the missing source", async () => {
    const studio = await startStudioServer({
      port, staticDir: resolve("docs"), dbPath: join(workDir, ".screenforge/projects.sqlite"),
      renderOutputDir: join(workDir, "renders"),
    });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();
      await checkLayout(page);
      await page.getByTestId("lang-toggle-btn").click();
      await checkLayout(page);
      await page.getByTestId("lang-toggle-btn").click();
      await importRecording(page);
      const id = await page.locator(".project-select").inputValue();
      const project = studio.store.getProject(id)!;
      expect(project.source.syntheticDemo).toBe(false);
      expect(project.source.assets?.video?.probe.hasAudio).toBe(true);
      await page.reload();
      await page.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 2);
      expect(await page.locator(".project-select").inputValue()).toBe(id);
      await verifyWebM(page, "workspace");
      await page.getByRole("button", { name: "1080p MP4" }).click();
      await page.getByTestId("ffmpeg-render-btn").click();
      await page.getByText("COMPLETED", { exact: true }).waitFor({ timeout: 60000 });
      const file = studio.store.listRenderJobs(id)[0]!.outputPath!;
      expect(measuredFrames(file).findIndex((rgb) => rgb[2]! > 200)).toBe(120);
      expect(audioStats(file).rms).toBeGreaterThan(-35);
      await page.goto("about:blank");
      rmSync(project.source.videoPath!);
      await page.goto(studio.baseUrl);
      await page.getByTestId("relink-video").setInputFiles(recording);
      await page.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 2);
      expect(studio.store.getProject(id)?.source.assetId).toBe(project.source.assetId);
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

  it("registers actual MediaRecorder screen, microphone mix and webcam WebM bytes", async () => {
    const studio = await startStudioServer({
      port, staticDir: resolve("docs"), dbPath: join(workDir, "capture/projects.sqlite"),
      renderOutputDir: join(workDir, "capture/renders"),
    });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();
      // Test signals only. Never touch a real desktop, microphone or camera.
      await page.evaluate(() => {
        const fakeVideo = (camera: boolean) => {
          const canvas = document.createElement("canvas");
          canvas.width = camera ? 240 : 480;
          canvas.height = camera ? 240 : 270;
          const ctx = canvas.getContext("2d")!;
          let t = 0;
          const draw = () => {
            ctx.fillStyle = camera ? "lime" : t++ > 12 ? "blue" : "red";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          };
          draw();
          setInterval(draw, 60);
          return canvas.captureStream(15);
        };
        const signal = async (frequency: number) => {
          const ctx = new AudioContext();
          await ctx.resume();
          const osc = ctx.createOscillator(), gain = ctx.createGain();
          const target = ctx.createMediaStreamDestination();
          gain.gain.value = 0.15;
          osc.frequency.value = frequency;
          osc.connect(gain).connect(target);
          osc.start();
          return target.stream;
        };
        Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
          value: async () => new MediaStream([...fakeVideo(false).getTracks(), ...(await signal(440)).getTracks()]),
        });
        Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
          value: async (constraints: MediaStreamConstraints) => constraints.video ? fakeVideo(true) : signal(880),
        });
      });
      await page.getByTestId("open-capture-btn").click();
      await page.getByText("Start Screen Capture").click();
      await page.getByText("Stop & Load Timeline").waitFor();
      await page.waitForTimeout(1900);
      await page.getByText("Stop & Load Timeline").click();
      await page.locator(".modal-card").waitFor({ state: "detached" });
      const id = await page.locator(".project-select").inputValue();
      const saved = studio.store.getProject(id)!;
      const main = saved.source.assets?.video!;
      expect(saved.cursorTrack.events).toEqual([]);
      expect(saved.zoomClips).toEqual([]);
      expect(saved.keystrokes).toEqual([]);
      const camera = saved.source.assets?.webcam!;
      expect(main.probe).toMatchObject({ hasAudio: true, width: 480, height: 270 });
      expect(camera.probe).toMatchObject({ hasVideo: true, width: 240, height: 240 });
      expect(main.probe.fps).toBeGreaterThan(5);
      expect(main.probe.fps).toBeLessThan(60);
      expect(audioStats(main.path).rms).toBeGreaterThan(-40);
      const frames = measuredFrames(main.path);
      expect(frames[1]![0]).toBeGreaterThan(200);
      expect(frames.at(-1)![2]).toBeGreaterThan(200);
      console.log("Chrome recording", { fps: main.probe.fps, duration: main.probe.durationSec, frames: frames.length });
      await page.reload();
      await page.waitForFunction(() => document.querySelectorAll("video").length === 2 &&
        Array.from(document.querySelectorAll("video")).every((video) => video.readyState >= 2));
      await page.getByTestId("open-export-btn").click();
      const download = page.waitForEvent("download", { timeout: 30000 });
      await page.getByTestId("export-webm-btn").click();
      const output = join(workDir, "recording-preview.webm");
      await (await download).saveAs(output);
      const preview = measuredFrames(output);
      expect(preview[1]![0]).toBeGreaterThan(200);
      expect(preview.at(-1)![2]).toBeGreaterThan(200);
      expect(audioStats(output).rms).toBeGreaterThan(-40);
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

  it("keeps sibling caches on activation and renders WebM in an offline subdirectory", async () => {
    const docs = resolve("docs");
    const base = `http://127.0.0.1:${port}/screenforge/`;
    const staticServer = createServer((req, res) => {
      if (req.url === "/seed") {
        res.writeHead(200, { "Content-Type": "text/html" }).end('<link rel="icon" href="data:,">');
        return;
      }
      const path = new URL(req.url!, base).pathname;
      if (!path.startsWith("/screenforge/")) { res.writeHead(404).end(); return; }
      const file = join(docs, path.slice("/screenforge/".length) || "index.html");
      const mime: Record<string, string> = {
        ".js": "application/javascript", ".css": "text/css", ".html": "text/html",
        ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml",
      };
      try {
        const data = readFileSync(file);
        res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/json" }).end(data);
      } catch { res.writeHead(404).end(); }
    });
    await new Promise<void>((resolve) => staticServer.listen(port, "127.0.0.1", resolve));
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 1440, height: 920 } });
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text()); });
    try {
      await page.goto(new URL("/seed", base).href);
      await page.evaluate(async () => {
        await caches.open("sibling-app-v1");
        await caches.open("screenforge-pwa-stale");
      });
      await page.goto(base);
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
      const keys = await page.evaluate(() => caches.keys());
      expect(keys).toContain("sibling-app-v1");
      expect(keys).not.toContain("screenforge-pwa-stale");
      await page.context().setOffline(true);
      await page.reload();
      await checkLayout(page);
      await page.getByTestId("lang-toggle-btn").click();
      await checkLayout(page);
      await page.getByTestId("lang-toggle-btn").click();
      await importRecording(page);
      await verifyWebM(page, "offline");
      expect(errors).toEqual([]);
    } finally {
      await page.context().setOffline(false);
      await page.close();
      staticServer.closeAllConnections();
      await new Promise<void>((resolve) => staticServer.close(() => resolve()));
    }
  });
});
