import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildFfmpegRenderPlan, normalizeProject, renderProjectWithFfmpeg, runCli } from "../../src/index.js";
import { ffmpeg } from "../media-fixtures.js";

const dir = mkdtempSync(join(tmpdir(), "screenforge-master-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const project = normalizeProject({
  source: { width: 320, height: 180, durationMs: 4000, fps: 8, syntheticDemo: true },
});
project.webcam.enabled = false;

describe("H.264 selection and voice mastering", () => {
  it("keeps dry runs offline, validates modes, separates VAAPI upload and software settings", async () => {
    const plan = await renderProjectWithFfmpeg(project, {
      encoder: "hardware", audioMastering: "clean-voice", dryRun: true, ffmpegBin: "missing", hasAudio: true,
    });
    expect(plan.encoder).toBeNull();
    expect(plan.plan.cliCommand).toContain("--encoder hardware --audio-mastering clean-voice");
    expect(plan.plan.passes[0]!.filterComplex).toContain("agate=");
    const vaapi = buildFfmpegRenderPlan(project, { preset: "4k" }, "h264_vaapi").passes[0]!;
    expect(vaapi.filterComplex).toContain("format=nv12,hwupload");
    expect(vaapi.args).toContain("-vaapi_device");
    expect(vaapi.args).not.toContain("-crf");
    const file = join(dir, "project.json");
    writeFileSync(file, JSON.stringify(project));
    for (const flag of ["--encoder", "--audio-mastering"]) {
      expect(await runCli(["render", file, "-o", "unused.mp4", "--dry-run", flag, "invalid"],
        { stdout: () => {}, stderr: () => {} })).toBe(1);
    }
    for (const preset of ["gif", "webm"] as const) {
      const p = buildFfmpegRenderPlan(project, { encoder: "hardware", preset, audioMastering: "clean-voice" });
      expect(p.videoEncoder).toBe(preset === "gif" ? "gif" : "libvpx-vp9");
      expect(p.audioMastering).toBe("off");
    }
  });

  it.skipIf(process.platform === "win32")("rejects listed but unusable hardware and retries a lost session from scratch", async () => {
    const file = join(dir, "ffmpeg");
    const small = normalizeProject({ source: { ...project.source, durationMs: 250 } });
    for (const failed of ["probe-failed", "encode-failed"]) {
      writeFileSync(file, `#!/bin/sh
case " $* " in
  *" -encoders "*) echo " V....D h264_nvenc test"; exit 0 ;;
  *" framecrc "*) ${failed === "probe-failed" ? "exit 0" : "echo '#codec_id 0: h264'; echo '#dimensions 0: 1920x1080'; echo '0,0,0,1,100,0x12'; echo '0,1,1,1,100,0x13'; exit 0"} ;;
  *" h264_nvenc "*) exit 1 ;;
  *) exec ffmpeg "$@" ;;
esac
`, { mode: 0o755 });
      const res = await renderProjectWithFfmpeg(small, {
        outputPath: join(dir, "fallback.mp4"), ffmpegBin: file, encoder: "hardware",
      });
      expect(res.encoder).toBe("libx264");
      expect(res.encoderFallback).toBe(failed);
      expect(res.probedOutput?.videoCodec).toBe("h264");
    }
  });

  it.each(["podcast-16lufs", "clean-voice"] as const)("measures decoded 440 Hz plus noise through %s including the final 20 ms", async audioMastering => {
    const source = join(dir, audioMastering + ".mkv");
    ffmpeg("-f", "lavfi", "-i", "color=c=navy:s=320x180:r=8:d=4",
      "-f", "lavfi", "-i", "sine=f=440:r=48000:d=4",
      "-f", "lavfi", "-i", "anoisesrc=r=48000:d=4:a=0.002:seed=13",
      "-filter_complex", "[1:a][2:a]amix=inputs=2:normalize=0[a]", "-map", "0:v", "-map", "[a]",
      "-c:v", "ffv1", "-c:a", "pcm_s16le", source);
    const outputPath = join(dir, audioMastering + ".mp4");
    const result = await renderProjectWithFfmpeg({ ...project, source: { ...project.source, syntheticDemo: false, videoPath: source } },
      { encoder: audioMastering === "clean-voice" ? "software" : "auto", audioMastering, outputPath });
    expect(result.encoder).toBe(result.plan.videoEncoder);
    if (audioMastering === "clean-voice") expect(result.encoder).toBe("libx264");
    expect(result.audioMastering).toBe(audioMastering);
    const measure = spawnSync("ffmpeg", ["-nostdin", "-i", outputPath, "-vn", "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"], { encoding: "utf8" });
    expect(measure.status).toBe(0);
    const stats = JSON.parse(measure.stderr.match(/\{\s*"input_i"[^}]+\}/)![0]);
    expect(Math.abs(Number(stats.input_i) + 16)).toBeLessThan(0.6);
    expect(Number(stats.input_tp)).toBeLessThan(-1);
    const pcm = ffmpeg("-i", outputPath, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1");
    const data = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    expect(data.length).toBeGreaterThanOrEqual(192000 - 1);
    expect(data.length).toBeLessThanOrEqual(192000 + 1024);
    let cycles = 0;
    for (let i = 1; i < 192000; i++) if (data[i - 1]! < 0 && data[i]! >= 0) cycles++;
    expect(Math.abs(cycles / 4 - 440)).toBeLessThan(3);
    for (const window of [data.slice(0, 960), data.slice(191040, 192000)]) {
      expect(Math.sqrt(window.reduce((sum, x) => sum + x*x, 0) / window.length)).toBeGreaterThan(0.08);
    }
    console.log({ audioMastering, encoder: result.encoder, LUFS: stats.input_i, peak: stats.input_tp, hz: cycles / 4, samples: data.length });
  }, 60000);
});
