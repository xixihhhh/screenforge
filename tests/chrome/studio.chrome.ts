import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudioServer } from "../../src/index.js";
import { audioStats, measuredFrames, redBlueClip } from "../media-fixtures.js";

const port = Number(process.env.SCREENFORGE_TEST_PORT ?? 4282);
const workDir = mkdtempSync(join(tmpdir(), "screenforge-chrome-"));
const recording = redBlueClip(workDir);
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch({
    channel: "chrome", headless: true,
    args: ["--use-mock-keychain", "--disable-background-networking", "--no-first-run", "--disable-sync"],
  });
});
afterAll(async () => {
  await browser?.close();
  rmSync(workDir, { recursive: true, force: true });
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
      await page.close();
      staticServer.closeAllConnections();
      await new Promise<void>((resolve) => staticServer.close(() => resolve()));
    }
  });
});
