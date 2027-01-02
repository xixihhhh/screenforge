import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStudioServer, computeStageLayout, renderProjectWithFfmpeg } from "../../src/index.js";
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
  it("switches all 4 device bezels, toggles velocity 3D tilt, previews keystroke HUD, and passes 1440/390 EN/ZH checks", async () => {
    const studio = await startStudioServer({
      port,
      staticDir: resolve("docs"),
      dbPath: join(workDir, "presentation/projects.sqlite"),
    });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();

      // 1. Live-switch all 4 device bezels and verify canvas visual output changes for each
      const canvasHashes: string[] = [];
      for (const frame of ["macos", "browser", "phone", "none"] as const) {
        await page.getByTestId(`frame-${frame}`).click();
        await page.waitForTimeout(80);
        expect(await page.getByTestId(`frame-${frame}`).getAttribute("aria-pressed")).toBe("true");
        const dataUrl = await page.getByTestId("cinema-stage-canvas").evaluate(
          (el: HTMLCanvasElement) => el.toDataURL("image/png"),
        );
        canvasHashes.push(dataUrl);
      }
      expect(new Set(canvasHashes).size).toBe(4);
      // Switch back to macos-window for tilt & HUD check
      await page.getByTestId("frame-macos").click();

      // 2. Toggle 3D perspective tilt & adjust strength slider
      const tiltToggle = page.getByTestId("tilt-3d-toggle");
      const tiltSlider = page.getByTestId("tilt-3d-strength");
      expect(await tiltToggle.getAttribute("aria-pressed")).toBe("true");
      await tiltSlider.fill("0.9");
      await tiltSlider.dispatchEvent("input");
      await tiltToggle.click();
      expect(await tiltToggle.getAttribute("aria-pressed")).toBe("false");
      await tiltToggle.click();
      expect(await tiltToggle.getAttribute("aria-pressed")).toBe("true");

      // 2b. Toggle Smart Click Spotlight Vignette, adjust strength & radius sliders, verify live Canvas diff
      const spotToggle = page.getByTestId("spotlight-toggle");
      const spotSlider = page.getByTestId("spotlight-strength");
      expect(await spotToggle.getAttribute("aria-pressed")).toBe("true");
      const spotOnPng = await page.getByTestId("cinema-stage-canvas").evaluate(
        (el: HTMLCanvasElement) => el.toDataURL("image/png"),
      );
      await spotSlider.fill("0.9");
      await spotSlider.dispatchEvent("input");
      await spotToggle.click();
      expect(await spotToggle.getAttribute("aria-pressed")).toBe("false");
      await page.waitForTimeout(60);
      const spotOffPng = await page.getByTestId("cinema-stage-canvas").evaluate(
        (el: HTMLCanvasElement) => el.toDataURL("image/png"),
      );
      expect(spotOnPng).not.toBe(spotOffPng);
      await spotToggle.click();
      expect(await spotToggle.getAttribute("aria-pressed")).toBe("true");

      // 3. Open Keys & Text tab, switch HUD positions, adjust duration, insert & preview keystroke HUD capsule
      await page.getByRole("tab", { name: "Keys & Text" }).click();
      const hudToggle = page.getByTestId("keystroke-hud-toggle");
      expect(await hudToggle.getAttribute("aria-pressed")).toBe("true");
      await page.getByTestId("keystroke-pos-bottom-right").click();
      expect(await page.getByTestId("keystroke-pos-bottom-right").getAttribute("aria-pressed")).toBe("true");
      await page.getByTestId("insert-key-enter").click();
      await page.waitForTimeout(100);
      const hudPixels = await page.getByTestId("cinema-stage-canvas").evaluate((el: HTMLCanvasElement) => {
        const ctx = el.getContext("2d")!;
        const w = el.width;
        const h = el.height;
        const data = ctx.getImageData(Math.floor(w * 0.55), Math.floor(h * 0.65), Math.floor(w * 0.45), Math.floor(h * 0.35)).data;
        let amber = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i]! > 180 && data[i + 1]! > 120 && data[i + 2]! < 110) amber++;
        }
        return amber;
      });
      expect(hudPixels).toBeGreaterThan(20);

      // 4. Verify 1440px and 390px EN & ZH zero-overflow on both Studio and Playground + strict self-canonical
      for (const lang of ["en", "zh"] as const) {
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 844 });
          await page.goto(`${studio.baseUrl}/?lang=${lang}`);
          await page.getByTestId("open-export-btn").waitFor();
          const studioCheck = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
          }));
          expect(studioCheck.overflow, `studio overflow ${lang}@${width}`).toBeLessThanOrEqual(0);
          expect(studioCheck.canonical).toBe("https://xixihhhh.github.io/screenforge/");

          await page.goto(`${studio.baseUrl}/redaction-playground.html?lang=${lang}`);
          await page.locator("#split").waitFor();
          const playgroundCheck = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href"),
          }));
          expect(playgroundCheck.overflow, `playground overflow ${lang}@${width}`).toBeLessThanOrEqual(0);
          expect(playgroundCheck.canonical).toBe("https://xixihhhh.github.io/screenforge/redaction-playground.html");
        }
      }
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

  it("requires consent on an owned page and imports only exact clicks, scroll and authorized shortcuts", async () => {
    const studio = await startStudioServer({ port, staticDir: resolve("docs"), dbPath: join(workDir, "events/projects.sqlite") });
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, locale: "en-US" });
    try {
      await page.route("**/demo-page", route => route.fulfill({ contentType: "text/html", body: `
        <button id="start" data-sforge-ignore>Start</button>
        <button id="stop" data-sforge-ignore>Stop</button>
        <input type=password><div contenteditable>private</div><output></output>
        <script type="module">
          import { startPageRecorder } from "./page-recorder.js";
          const output = document.querySelector("output");
          let session = startPageRecorder();
          output.textContent = session ? "unexpected" : "idle";
          document.querySelector("#start").onclick = () => {
            session = startPageRecorder();
            output.textContent = session ? "capturing" : "denied";
          };
          document.querySelector("#stop").onclick = () => session.download();
        </script>` }));
      await page.goto(studio.baseUrl + "/demo-page");
      await page.getByText("idle").waitFor();
      page.once("dialog", dialog => dialog.dismiss());
      await page.locator("#start").click();
      await page.getByText("denied").waitFor();
      await page.mouse.click(100, 200);
      page.once("dialog", dialog => dialog.accept());
      await page.locator("#start").click();
      await page.getByText("capturing").waitFor();
      await page.locator("input").click();
      await page.keyboard.type("private-42!");
      await page.keyboard.press("Control+x");
      await page.locator("[contenteditable]").click();
      await page.keyboard.press("Control+y");
      await page.mouse.click(360, 460);
      await page.keyboard.type("password");
      await page.keyboard.press("Shift+J");
      await page.keyboard.press("Control+b");
      await page.mouse.wheel(0, 123);
      await page.waitForTimeout(90);
      await page.mouse.click(1080, 230);
      await page.waitForTimeout(80);
      const pending = page.waitForEvent("download");
      await page.locator("#stop").click();
      const downloaded = await pending;
      expect(downloaded.suggestedFilename()).toMatch(/\.sforge-telemetry\.json$/);
      const file = join(workDir, downloaded.suggestedFilename());
      await downloaded.saveAs(file);
      const content = readFileSync(file, "utf8");
      expect(content).not.toMatch(/password|private|https?:|demo-page|target|label/i);
      const events = JSON.parse(content).events;
      expect(events).toEqual([
        { kind: "click", x: 0.25, y: 0.5, button: "left", tMs: expect.any(Number) },
        { kind: "keydown", key: "b", modifiers: ["Ctrl"], tMs: expect.any(Number) },
        { kind: "scroll", deltaX: 0, deltaY: 123, x: 0.25, y: 0.5, tMs: expect.any(Number) },
        { kind: "click", x: 0.75, y: 0.25, button: "left", tMs: expect.any(Number) },
      ]);
      await page.goto(studio.baseUrl);
      await page.locator(".project-select").waitFor();
      await importRecording(page);
      const id = await page.locator(".project-select").inputValue();
      await page.getByTestId("open-capture-btn").click();
      await page.getByText("Import Local Media").click();
      await page.locator("#sf-cursor-import").setInputFiles(file);
      const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/api/projects/"));
      await page.getByTestId("apply-telemetry").click();
      await saved;
      const edited = studio.store.getProject(id)!;
      expect(edited.cursorTrack.events).toEqual(events);
      expect(edited.zoomClips.map(z => [z.focusX, z.focusY])).toEqual([[0.25, 0.5], [0.75, 0.25]]);
      expect(edited.keystrokes.map(k => k.keys)).toEqual([["⌃", "B"]]);
      expect(edited.source.assets?.video).toBeDefined();
    } finally {
      await page.close();
      await studio.close();
    }
  });

  it("edits source intervals, moves and previews a mask, and matches 4K frame positions", async () => {
    const studio = await startStudioServer({ port, staticDir: resolve("docs"), dbPath: join(workDir, "edit/projects.sqlite") });
    let tab: Page | undefined;
    try {
      const { page, errors } = await open(studio.baseUrl);
      tab = page;
      await page.locator(".project-select").waitFor();
      await importRecording(page);
      const id = await page.locator(".project-select").inputValue();
      await page.getByTestId("draw-mask").click();
      const box = (await page.getByTestId("mask-selection").boundingBox())!;
      const drag = async (x: number, y: number, dx: number, dy: number) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 5 });
        await page.mouse.up();
      };
      await drag(box.x + 0.24 * box.width, box.y + 0.24 * box.height, box.width * 0.28, box.height * 0.28);
      await page.locator(".mask-row summary").click();
      const margin = page.getByLabel("Margin px");
      await margin.fill("8");
      await margin.press("Enter");
      const lane = page.getByTestId("mask-lane");
      await lane.scrollIntoViewIfNeeded();
      const laneWidth = (await lane.boundingBox())!.width;
      for (const [grip, delta] of [["start", 0.2], ["end", -0.4], ["move", 0.1]] as const) {
        const gripBox = (await lane.locator(`[data-grip="${grip}"]`).boundingBox())!;
        await drag(gripBox.x + gripBox.width / 2, gripBox.y + 10, delta * laneWidth, 0);
      }
      await page.getByTestId("mask-preview").click();
      await page.waitForFunction(() => Math.abs(document.querySelector("video")!.currentTime - 2) < 0.1);
      await page.getByTestId("mask-move").click();
      const moving = (await page.getByTestId("moving-mask").boundingBox())!;
      const saved = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/api/projects/"));
      await drag(moving.x + moving.width / 2, moving.y + moving.height / 2, box.width * 0.1, box.height * 0.1);
      await saved;
      const mask = studio.store.getProject(id)!.redactionMasks![0]!;
      expect(mask.x).toBeCloseTo(0.34, 2);
      expect(mask.y).toBeCloseTo(0.34, 2);
      expect(mask.paddingPx).toBe(8);
      expect(Math.abs(mask.startMs! - 1200)).toBeLessThan(40);
      expect(Math.abs(mask.endMs! - 2800)).toBeLessThan(40);
      await page.reload();
      await page.locator(".mask-row").waitFor();
      await page.getByTestId("mask-preview").click();
      for (const [frame, ratio] of [["browser", "16:9"], ["phone", "9:16"], ["macos", "1:1"]] as const) {
        await page.getByTestId(`frame-${frame}`).click();
        await page.getByRole("button", { name: ratio, exact: true }).click();
        // The separate cursor overlay sits at the center. Sample inside the mask but away from the pointer.
        await page.waitForFunction(() => {
          const c = document.querySelector("canvas.stage-canvas") as HTMLCanvasElement;
          const px = c.getContext("2d")!.getImageData(c.width * 0.47, c.height / 2, 1, 1).data;
          return px[0] === 0 && px[1] === 0 && px[2] === 0 && px[3] === 255;
        });
        const sample = await page.locator("canvas.stage-canvas").evaluate((el: HTMLCanvasElement) => {
          const row = el.getContext("2d")!.getImageData(0, el.height / 2, el.width, 1).data;
          return { width: el.width, height: el.height, redOrBlue: Array.from({ length: el.width }, (_, i) =>
            Math.abs(row[i * 4]! - row[i * 4 + 2]!) > 180) };
        });
        const project = studio.store.getProject(id)!;
        project.stage.aspectRatio = ratio;
        project.stage.windowFrame = frame;
        project.videoSegments = [{ id: "test", startMs: 0, endMs: 250, speed: 1, muted: false, sourceInMs: 2100 }];
        const out = join(workDir, frame + ".mp4");
        const res = await renderProjectWithFfmpeg(project, { outputPath: out, preset: "4k", fps: 8, encoder: "software" });
        const layout = computeStageLayout(project, res.plan.width, res.plan.height);
        const decoded = ffmpeg("-i", out, "-vf", "format=rgb24,crop=iw:1:0:ih/2", "-frames:v", "1", "-f", "rawvideo", "pipe:1");
        const scale = res.plan.width / sample.width;
        expect(decoded.length).toBe(res.plan.width * 3);
        const previewStart = sample.redOrBlue.indexOf(true);
        const encodedStart = Math.floor(decoded.findIndex((v, i) => i % 3 === 2 && v - decoded[i - 2]! > 180) / 3);
        expect(Math.abs(previewStart * scale - layout.contentX)).toBeLessThan(5);
        expect(Math.abs(encodedStart - layout.contentX)).toBeLessThan(5);
        expect(decoded[3 * Math.floor(res.plan.width * 0.47) + 2]).toBeLessThan(10);
        console.log({ frame, ratio, previewStart, encodedStart, expected: layout.contentX });
      }
      expect(errors).toEqual([]);
    } finally {
      await tab?.close();
      await studio.close();
    }
  });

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
      await page.getByLabel("H.264 encoder").selectOption("software");
      await page.getByLabel("Voice mastering").selectOption("clean-voice");
      await page.getByTestId("ffmpeg-render-btn").click();
      await page.getByText("COMPLETED", { exact: true }).waitFor({ timeout: 60000 });
      expect(await page.getByTestId("render-receipt").innerText()).toContain("libx264");
      expect(studio.store.listRenderJobs(id)[0]).toMatchObject({ encoder: "libx264", audioMastering: "clean-voice" });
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
      await page.goto(base + "redaction-playground.html?lang=en");
      await page.locator("#motion").click();
      expect(await page.locator("#left-count").innerText()).not.toMatch(/^0 /);
      expect(await page.locator("#right-count").innerText()).toMatch(/^0 /);
      await page.locator("#sample-text").pressSequentially("hello");
      await page.keyboard.insertText("秘密");
      await page.locator("#sample-password").pressSequentially("private");
      expect(await page.locator("#log").innerText()).toBe("[]");
      await page.locator("#pad").click();
      await page.keyboard.press("Control+Shift+k");
      const log = JSON.parse(await page.locator("#log").innerText());
      expect(log).toMatchObject([{ kind: "click" }, { kind: "keydown", modifiers: ["Ctrl", "Shift"], key: "k" }]);
      await page.locator("#clear").click();
      expect(await page.locator("#log").innerText()).toBe("[]");
      await page.context().setOffline(true);
      await page.goto(base + "redaction-playground.html?lang=zh");
      expect(await page.locator("h1").innerText()).toContain("遮罩");
      await page.goto(base);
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
