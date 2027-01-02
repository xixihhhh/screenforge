import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SCREENFORGE_MCP_TOOLS,
  SCREENFORGE_VERSION,
  createDemoCursorTrack,
  encodeWavBuffer,
  handleMcpRequest,
  runCli,
  synthesizeDemoSpeechPcm,
} from "../../src/index.js";

function runProcess(
  cmd: string,
  args: string[],
  stdinData?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    child.on("close", (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
    if (stdinData !== undefined) {
      child.stdin.write(stdinData);
    }
    child.stdin.end();
  });
}

describe("CLI & 10-Tool Stdio MCP Server", () => {
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "screenforge-cli-mcp-test-"));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("prints version 0.6.0 and complete help text", async () => {
    let out = "";
    let err = "";
    const codeV = await runCli(["--version"], {
      stdout: (s) => (out += s),
      stderr: (s) => (err += s),
    });
    expect(codeV).toBe(0);
    expect(out.trim()).toBe(SCREENFORGE_VERSION);
    expect(err).toBe("");

    let helpOut = "";
    const codeH = await runCli(["--help"], {
      stdout: (s) => (helpOut += s),
      stderr: () => {},
    });
    expect(codeH).toBe(0);
    expect(helpOut).toContain("screenforge studio");
    expect(helpOut).toContain("screenforge present");
    expect(helpOut).toContain("screenforge render");
    expect(helpOut).toContain("screenforge auto-zoom");
    expect(helpOut).toContain("screenforge silence-cut");
    expect(helpOut).toContain("screenforge export-fcpxml");
    expect(helpOut).toContain("screenforge export-cutstudio");
    expect(helpOut).toContain("screenforge init-demo");
    expect(helpOut).toContain("screenforge mcp");
  });

  it("runs init-demo, export-fcpxml, export-manifest, auto-zoom, and silence-cut CLI commands", async () => {
    const demoPath = join(workDir, "demo.sforge.json");
    const fcpxmlPath = join(workDir, "demo.fcpxml");
    const manifestPath = join(workDir, "demo.shot-manifest.json");
    const overlayPath = join(workDir, "demo.cutstudio.overlay.v1.json");
    const cursorPath = join(workDir, "cursor.json");
    const zoomOutPath = join(workDir, "zooms.json");
    const wavPath = join(workDir, "speech.wav");
    const silOutPath = join(workDir, "silence.json");

    writeFileSync(cursorPath, JSON.stringify(createDemoCursorTrack()));
    writeFileSync(wavPath, encodeWavBuffer(synthesizeDemoSpeechPcm(16000, 16000), 16000));

    const silentIo = { stdout: () => {}, stderr: () => {} };
    expect(await runCli(["init-demo", demoPath, "--name", "CLI Demo"], silentIo)).toBe(0);
    expect(existsSync(demoPath)).toBe(true);

    expect(await runCli(["export-fcpxml", demoPath, "-o", fcpxmlPath], silentIo)).toBe(0);
    expect(readFileSync(fcpxmlPath, "utf8")).toContain(`<fcpxml version="1.10">`);

    expect(await runCli(["export-manifest", demoPath, "-o", manifestPath], silentIo)).toBe(0);
    const man = JSON.parse(readFileSync(manifestPath, "utf8")) as { schema_version: string };
    expect(man.schema_version).toBe("1.0");

    expect(await runCli(["export-cutstudio", demoPath, "-o", overlayPath, "--fps", "60"], silentIo)).toBe(0);
    const overlay = JSON.parse(readFileSync(overlayPath, "utf8")) as {
      schema: string;
      targetTrack: { lane: string; engine: string };
      v2Clips: unknown[];
      clickFocusPoints: unknown[];
      keystrokeHudEvents: unknown[];
    };
    expect(overlay.schema).toBe("cutstudio.overlay.v1");
    expect(overlay.targetTrack.lane).toBe("V2");
    expect(overlay.targetTrack.engine).toBe("screenforge");
    expect(overlay.v2Clips.length).toBeGreaterThanOrEqual(3);
    expect(overlay.clickFocusPoints.length).toBeGreaterThanOrEqual(3);
    expect(overlay.keystrokeHudEvents.length).toBeGreaterThanOrEqual(3);

    expect(await runCli(["auto-zoom", cursorPath, "-o", zoomOutPath], silentIo)).toBe(0);
    const zRes = JSON.parse(readFileSync(zoomOutPath, "utf8")) as { zoomClips: unknown[] };
    expect(zRes.zoomClips.length).toBeGreaterThanOrEqual(3);

    expect(await runCli(["silence-cut", wavPath, "-o", silOutPath], silentIo)).toBe(0);
    const sRes = JSON.parse(readFileSync(silOutPath, "utf8")) as { silenceRegions: unknown[] };
    expect(sRes.silenceRegions.length).toBe(2);
  });

  it("executes CLI render --dry-run and real synthetic GIF render", async () => {
    const shortProjPath = join(workDir, "short-cli.sforge.json");
    writeFileSync(
      shortProjPath,
      JSON.stringify({
        id: "cli-short",
        name: "CLI Short",
        source: { width: 640, height: 360, fps: 12, durationMs: 1000, syntheticDemo: true },
        videoSegments: [{ id: "s1", startMs: 0, endMs: 1000, sourceInMs: 0, muted: false, speed: 1 }],
      }),
    );

    let dryOut = "";
    expect(
      await runCli(
        ["render", shortProjPath, "-o", join(workDir, "dry.mp4"), "--res", "4k", "--fps", "60", "--dry-run"],
        { stdout: (s) => (dryOut += s), stderr: () => {} },
      ),
    ).toBe(0);
    expect(JSON.parse(dryOut).width).toBe(3840);

    const gifOut = join(workDir, "cli-out.gif");
    expect(
      await runCli(["render", shortProjPath, "-o", gifOut, "--res", "gif", "--fps", "10", "--synthetic"], {
        stdout: () => {},
        stderr: () => {},
      }),
    ).toBe(0);
    expect(existsSync(gifOut)).toBe(true);
  });

  it("runs built dist/cli/index.js cleanly through a symlink (Homebrew / npx --package safety)", async () => {
    const distCli = resolve(process.cwd(), "dist/cli/index.js");
    expect(existsSync(distCli)).toBe(true);

    const symlinkBin = join(workDir, "screenforge-symlink");
    symlinkSync(distCli, symlinkBin);

    const res = await runProcess(process.execPath, [symlinkBin, "--version"]);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe("0.6.0");
  });

  it("exposes all exact 10 MCP tools in tools/list", async () => {
    const initRes = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect((initRes?.result as { serverInfo: { name: string } }).serverInfo.name).toBe("screenforge");

    const listRes = await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const tools = (
      listRes?.result as {
        tools: Array<{
          name: string;
          annotations?: {
            title?: string;
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
            openWorldHint?: boolean;
          };
        }>;
      }
    ).tools;
    expect(tools.length).toBe(10);
    expect(SCREENFORGE_MCP_TOOLS.length).toBe(10);
    expect(tools.map((t) => t.name)).toEqual([
      "create_demo_project",
      "set_studio_presentation",
      "generate_auto_zoom",
      "evaluate_camera_path",
      "detect_silence_cuts",
      "compile_ffmpeg_plan",
      "render_project",
      "export_fcpxml",
      "export_shot_manifest",
      "export_cutstudio_overlay",
    ]);
    for (const tool of tools) {
      expect(typeof tool.annotations?.title).toBe("string");
      expect((tool.annotations?.title ?? "").length).toBeGreaterThan(0);
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(typeof tool.annotations?.destructiveHint).toBe("boolean");
      expect(typeof tool.annotations?.idempotentHint).toBe("boolean");
      expect(typeof tool.annotations?.openWorldHint).toBe("boolean");
    }
  });

  it("executes all 10 MCP tools cleanly via handleMcpRequest", async () => {
    const demoFile = join(workDir, "mcp-demo.sforge.json");
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await handleMcpRequest({
        jsonrpc: "2.0",
        id: name,
        method: "tools/call",
        params: { name, arguments: args },
      });
      const result = res?.result as { isError: boolean; structuredContent: Record<string, unknown> };
      expect(result.isError).toBe(false);
      return result.structuredContent;
    };

    const r1 = await call("create_demo_project", { outputPath: demoFile });
    expect(r1.outputPath).toBe(demoFile);

    const r1b = await call("set_studio_presentation", {
      projectPath: demoFile,
      outputPath: demoFile,
      bezel: "browser-chrome",
      windowUrl: "https://studio.screenforge.dev/demo",
      wallpaperPreset: "emerald-dusk",
      tilt3dEnabled: true,
      tilt3dStrength: 0.7,
      spotlightEnabled: true,
      spotlightStrength: 0.65,
      spotlightRadius: 0.22,
      keystrokeEnabled: true,
      keystrokePosition: "bottom-right",
      keystrokeDisplayMs: 1600,
    });
    expect((r1b.stage as { windowFrame: string }).windowFrame).toBe("browser-chrome");
    expect((r1b.stage as { tilt3dStrength: number }).tilt3dStrength).toBe(0.7);

    const r2 = await call("generate_auto_zoom", { cursorTrack: createDemoCursorTrack() });
    expect((r2.zoomClips as unknown[]).length).toBeGreaterThanOrEqual(3);

    const r3 = await call("evaluate_camera_path", { projectPath: demoFile, fps: 30, maxSamples: 12 });
    expect(r3.maxScaleObserved as number).toBeGreaterThan(1.5);

    const r4 = await call("detect_silence_cuts", { durationMs: 16000 });
    expect((r4.silenceRegions as unknown[]).length).toBe(2);

    const r5 = await call("compile_ffmpeg_plan", { projectPath: demoFile, preset: "4k", fps: 60 });
    expect(r5.width).toBe(3840);

    const r6 = await call("render_project", {
      projectPath: demoFile,
      outputPath: join(workDir, "mcp-dry.mp4"),
      preset: "1080p",
      dryRun: true,
    });
    expect(r6.dryRun).toBe(true);

    const r7 = await call("export_fcpxml", { projectPath: demoFile });
    expect(String(r7.fcpxml)).toContain(`<fcpxml version="1.10">`);

    const r8 = await call("export_shot_manifest", { projectPath: demoFile });
    expect((r8.manifest as { schema_version: string }).schema_version).toBe("1.0");

    const overlayOut = join(workDir, "mcp-overlay.cutstudio.overlay.v1.json");
    const r9 = await call("export_cutstudio_overlay", {
      projectPath: demoFile,
      fps: 60,
      outputPath: overlayOut,
    });
    expect(r9.outputPath).toBe(overlayOut);
    const overlayPayload = r9.overlay as {
      schema: string;
      presentation: { deviceBezel: { style: string }; spotlight: { enabled: boolean; strength: number } };
      v2Clips: unknown[];
    };
    expect(overlayPayload.schema).toBe("cutstudio.overlay.v1");
    expect(overlayPayload.presentation.deviceBezel.style).toBe("browser-chrome");
    expect(overlayPayload.presentation.spotlight.enabled).toBe(true);
    expect(overlayPayload.presentation.spotlight.strength).toBe(0.65);
    expect(overlayPayload.v2Clips.length).toBeGreaterThanOrEqual(3);
  });

  it("speaks both Content-Length framed and newline-delimited JSON-RPC over real stdio process", async () => {
    const distCli = resolve(process.cwd(), "dist/cli/index.js");

    // 1. LSP Content-Length framing
    const req1 = JSON.stringify({ jsonrpc: "2.0", id: 10, method: "initialize" });
    const req2 = JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" });
    const framed =
      `Content-Length: ${Buffer.byteLength(req1)}\r\n\r\n${req1}` +
      `Content-Length: ${Buffer.byteLength(req2)}\r\n\r\n${req2}`;

    const framedRes = await runProcess(process.execPath, [distCli, "mcp"], framed);
    expect(framedRes.code).toBe(0);
    expect(framedRes.stdout).toContain("Content-Length:");
    expect(framedRes.stdout).toContain(`"id":10`);
    expect(framedRes.stdout).toContain(`"create_demo_project"`);

    // 2. Newline-delimited JSON-RPC framing
    const ndjson =
      `${JSON.stringify({ jsonrpc: "2.0", id: 20, method: "ping" })}\n` +
      `${JSON.stringify({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "export_shot_manifest", arguments: {} } })}\n`;
    const ndRes = await runProcess(process.execPath, [distCli, "mcp"], ndjson);
    expect(ndRes.code).toBe(0);
    const lines = ndRes.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: number; result?: { isError?: boolean } });
    expect(lines.length).toBe(2);
    expect(lines[0]!.id).toBe(20);
    expect(lines[1]!.id).toBe(21);
    expect(lines[1]!.result?.isError).toBe(false);
  });
});
