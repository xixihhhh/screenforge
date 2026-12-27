import { describe, expect, it } from "vitest";
import {
  buildFfmpegRenderPlan,
  createDemoProject,
  exportFcpxml,
  exportShotManifest,
  exportSrt,
  exportVtt,
  remapCaptionsForSegments,
} from "../../src/browser-engine.js";

describe("NLE Exporters (FCPXML v1.10, shot-manifest v1.0, SRT/VTT) & FFmpeg Plan", () => {
  it("exports valid FCPXML v1.10 with resources, rational timing, keyframes, PiP, captions & markers", () => {
    const project = createDemoProject();
    project.name = `Launch & "Scale" <Demo>`;
    const xml = exportFcpxml(project, { fps: 60 });

    expect(xml).toContain(`<?xml version="1.0" encoding="UTF-8"?>`);
    expect(xml).toContain(`<!DOCTYPE fcpxml>`);
    expect(xml).toContain(`<fcpxml version="1.10">`);
    expect(xml).toContain(`frameDuration="100/6000s"`);
    expect(xml).toContain(`<resources>`);
    expect(xml).toContain(`<asset id="r2"`);
    expect(xml).toContain(`<asset id="r3"`); // Webcam PiP asset
    expect(xml).toContain(`<sequence format="r1"`);
    expect(xml).toContain(`<adjust-transform position="0 0" scale="1 1" anchor="0 0">`);
    expect(xml).toContain(`<param name="scale">`);
    expect(xml).toContain(`<keyframeAnimation>`);
    expect(xml).toContain(`lane="1" name="Webcam PiP"`);
    expect(xml).toContain(`lane="2" name="Caption 1"`);
    expect(xml).toContain(`<marker start=`);
    // Proper XML escaping
    expect(xml).toContain(`Launch &amp; &quot;Scale&quot; &lt;Demo&gt;`);
    expect(xml).not.toContain(`Launch & "Scale"`);
  });

  it("emits FCPXML timeMap speed ramps and muted volume tags on speed/muted segments", () => {
    const project = createDemoProject();
    project.videoSegments = [
      { id: "s1", startMs: 0, endMs: 4000, sourceInMs: 0, muted: true, speed: 2.0, label: "Fast Intro" },
    ];
    const xml = exportFcpxml(project, { fps: 30 });
    expect(xml).toContain(`frameDuration="100/3000s"`);
    expect(xml).toContain(`<timeMap>`);
    expect(xml).toContain(`<timept time="4s" value="8s" interp="linear"/>`);
    expect(xml).toContain(`<adjust-volume amount="-96dB"/>`);
  });

  it("exports CutBridge/ClipForge/HotClip-compatible shot-manifest.json v1.0", () => {
    const project = createDemoProject({ applySilenceCut: true });
    const manifest = exportShotManifest(project);

    expect(manifest.schema_version).toBe("1.0");
    expect(manifest.source_tool).toBe("screenforge");
    expect(manifest.source).toBe(manifest.source_tool);
    expect(manifest.metadata.screenforge).toBeDefined();
    expect(manifest.fps).toBe(60);
    expect(manifest.aspect_ratio).toBe("16:9");
    expect(manifest.tracks.map((t) => t.kind)).toContain("video");
    expect(manifest.tracks.map((t) => t.kind)).toContain("audio");
    expect(manifest.tracks.map((t) => t.kind)).toContain("overlay");
    expect(manifest.tracks.map((t) => t.kind)).toContain("subtitle");
    expect(manifest.shots.length).toBe(3);

    for (let i = 0; i < manifest.shots.length; i++) {
      const shot = manifest.shots[i]!;
      expect(shot.source_out_s).toBeGreaterThan(shot.source_in_s);
      expect(shot.timeline_out_s).toBeGreaterThan(shot.timeline_in_s);
      if (i > 0) {
        expect(shot.timeline_in_s).toBeCloseTo(manifest.shots[i - 1]!.timeline_out_s, 2);
      }
    }

    const sfMeta = manifest.metadata.screenforge as Record<string, unknown>;
    expect(Array.isArray(sfMeta.zoomClips)).toBe(true);
    expect(sfMeta.stage).toBeDefined();
    expect(sfMeta.webcam).toBeDefined();
  });

  it("exports valid SRT and WebVTT caption tracks", () => {
    const project = createDemoProject();
    const srt = exportSrt(project.audio.captions);
    const vtt = exportVtt(project.audio.captions);

    expect(srt).toContain("1\n00:00:00,300 --> 00:00:03,950\n");
    expect(srt).toContain("4\n00:00:14,700 --> 00:00:15,900\n");
    expect(vtt.startsWith("WEBVTT\n\n")).toBe(true);
    expect(vtt).toContain("00:00:00.300 --> 00:00:03.950\n<v Narrator>");
  });

  it("remaps caption timings accurately when silence cuts remove dead air", () => {
    const project = createDemoProject({ applySilenceCut: true });
    const remapped = remapCaptionsForSegments(project.audio.captions, project.videoSegments);
    expect(remapped.length).toBe(4);
    // Caption 2 started at 5550ms in source, after removing ~1060ms first pause it shifts earlier!
    expect(remapped[1]!.startMs).toBeLessThan(5000);
    // Caption 4 shifted earlier by both pauses (~2.3s)
    expect(remapped[3]!.startMs).toBeLessThan(13000);
  });

  it("compiles 4K 60fps MP4 FFmpeg plan with frame-by-frame spring compositor and CLI command", () => {
    const project = createDemoProject({ applySilenceCut: true });
    const plan = buildFfmpegRenderPlan(project, {
      preset: "4k",
      fps: 60,
      inputVideoPath: "/tmp/capture.mp4",
      outputPath: "/tmp/master-4k.mp4",
      hasAudio: true,
    });

    expect(plan.width).toBe(3840);
    expect(plan.height).toBe(2160);
    expect(plan.fps).toBe(60);
    expect(plan.hasZoomAnimation).toBe(true);
    expect(plan.passes.length).toBe(1);
    expect(plan.compositor).toBe("canvas-rgba");
    expect(plan.passes[0]!.filterComplex).toContain("concat=n=3:v=0:a=1");
    expect(plan.physicsHz).toBe(120);
    expect(plan.passes[0]!.args).toEqual(expect.arrayContaining(["rawvideo", "rgba", "pipe:0"]));
    expect(plan.passes[0]!.args).toContain("libx264");
    expect(plan.passes[0]!.args).toContain("+faststart");
    expect(plan.cliCommand).toContain("screenforge render");
    expect(plan.cliCommand).toContain("--res 4k");
  });

  it("compiles true 2-pass Palette GIF plan (palettegen + paletteuse Bayer dither)", () => {
    const project = createDemoProject();
    const plan = buildFfmpegRenderPlan(project, {
      preset: "gif",
      fps: 15,
      outputPath: "/tmp/demo.gif",
    });
    expect(plan.passes.length).toBe(2);
    expect(plan.passes[0]!.name).toBe("gif-palettegen");
    expect(plan.passes[0]!.filterComplex).toContain("palettegen=max_colors=256:stats_mode=diff");
    expect(plan.passes[1]!.name).toBe("gif-paletteuse");
    expect(plan.passes[1]!.filterComplex).toContain("paletteuse=dither=bayer");
    expect(plan.width).toBeLessThanOrEqual(960);
  });

  it("compiles WebM VP9 + Opus plan and honors 9:16 vertical aspect ratio", () => {
    const project = createDemoProject();
    project.stage.aspectRatio = "9:16";
    const plan = buildFfmpegRenderPlan(project, {
      preset: "webm",
      fps: 30,
      hasAudio: true,
      outputPath: "/tmp/vertical.webm",
    });
    expect(plan.width).toBe(1080);
    expect(plan.height).toBe(1920);
    expect(plan.passes[0]!.args).toContain("libvpx-vp9");
    expect(plan.passes[0]!.args).toContain("libopus");
  });
});
