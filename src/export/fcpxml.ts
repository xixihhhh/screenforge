/**
 * DaVinci Resolve, Final Cut Pro & CutBridge-compatible FCPXML v1.10 Exporter.
 *
 * Emits exact rational frame math (`100/6000s` for 60fps, `100/3000s` for 30fps),
 * `<resources>` (`<format>`, `<asset>` + `<media-rep>`, title `<effect>`),
 * primary `<spine>` video segments with `<timeMap>` speed ramps & spring camera
 * `<adjust-transform>` `<keyframeAnimation>`, connected Webcam PiP on `lane="1"`,
 * connected `<title>` captions on `lane="2"`, and `<marker>` beats for zoom clips
 * & keystroke HUD shortcuts.
 *
 * 100% browser-safe — zero Node imports.
 */
import {
  type ScreenForgeProject,
  resolveOutputDimensions,
} from "../types/project.js";
import { evaluateCameraAt } from "../engine/spring-camera.js";
import { getTimelineDurationMs, mapSourceToTimelineMs } from "../engine/timeline.js";
import { remapCaptionsForSegments } from "./captions.js";

export interface FcpxmlExportOptions {
  /** Override output frame rate (defaults to project.source.fps, e.g. 60 or 30) */
  fps?: number;
  /** Override media file URL for main screen capture */
  sourceUrl?: string;
  /** Keyframe sampling interval in milliseconds for spring camera export (default: 250ms) */
  keyframeStepMs?: number;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toFileUrl(filePath: string | undefined, fallbackName: string): string {
  const raw = filePath?.trim();
  if (!raw) return `file:///screenforge/${encodeURIComponent(fallbackName)}`;
  if (raw.startsWith("file://") || /^https?:\/\//i.test(raw)) return raw;
  const normalized = raw.replace(/\\/g, "/");
  const prefixed = normalized.startsWith("/") ? normalized : `/${normalized}`;
  const encoded = prefixed
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")
    .replace(/%3A/gi, ":");
  return `file://${encoded}`;
}

function frameDurationRational(fps: number): { num: number; den: number; str: string } {
  const rounded = Math.round(fps);
  if (rounded === 24) return { num: 100, den: 2400, str: "100/2400s" };
  if (rounded === 25) return { num: 100, den: 2500, str: "100/2500s" };
  if (rounded === 30) return { num: 100, den: 3000, str: "100/3000s" };
  if (rounded === 50) return { num: 100, den: 5000, str: "100/5000s" };
  return { num: 100, den: 6000, str: "100/6000s" };
}

function msToFcpxmlTime(ms: number, fps: number): string {
  const fd = frameDurationRational(fps);
  const frames = Math.max(0, Math.round((Math.max(0, ms) / 1000) * (fd.den / fd.num)));
  if (frames === 0) return "0s";
  const num = frames * fd.num;
  if (num % fd.den === 0) {
    return `${num / fd.den}s`;
  }
  return `${num}/${fd.den}s`;
}

function round3(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/**
 * Generates a valid DaVinci Resolve / Final Cut Pro / CutBridge FCPXML v1.10 document.
 */
export function exportFcpxml(
  project: ScreenForgeProject,
  options: FcpxmlExportOptions = {},
): string {
  const fps = options.fps ?? project.source.fps ?? 60;
  const fd = frameDurationRational(fps);
  const dims = resolveOutputDimensions(project.stage.aspectRatio, "1080p");
  const totalTimelineMs = Math.max(100, getTimelineDurationMs(project));
  const sourceDurMs = Math.max(totalTimelineMs, project.source.durationMs);
  const keyframeStepMs = Math.max(80, options.keyframeStepMs ?? 250);

  const mainUrl = toFileUrl(options.sourceUrl ?? project.source.videoPath, `${project.id}.mp4`);
  const webcamUrl = project.webcam.enabled
    ? toFileUrl(project.source.webcamPath, `${project.id}-webcam.mp4`)
    : null;

  const lines: string[] = [];
  lines.push(`<?xml version="1.0" encoding="UTF-8"?>`);
  lines.push(`<!DOCTYPE fcpxml>`);
  lines.push(`<fcpxml version="1.10">`);
  lines.push(`  <resources>`);
  lines.push(
    `    <format id="r1" name="FFVideoFormat${dims.height}p${Math.round(fps)}" frameDuration="${fd.str}" width="${dims.width}" height="${dims.height}" colorSpace="1-1-1 (Rec. 709)"/>`,
  );
  lines.push(
    `    <asset id="r2" name="${escapeXml(project.name)}" start="0s" duration="${msToFcpxmlTime(sourceDurMs, fps)}" hasVideo="1" format="r1" hasAudio="${project.audio.muted ? "0" : "1"}" audioSources="1" audioChannels="2" audioRate="${project.audio.sampleRate || 48000}">`,
  );
  lines.push(`      <media-rep kind="original-media" src="${escapeXml(mainUrl)}"/>`);
  lines.push(`    </asset>`);

  if (webcamUrl) {
    lines.push(
      `    <asset id="r3" name="${escapeXml(project.name)} (Webcam PiP)" start="0s" duration="${msToFcpxmlTime(sourceDurMs, fps)}" hasVideo="1" format="r1" hasAudio="0">`,
    );
    lines.push(`      <media-rep kind="original-media" src="${escapeXml(webcamUrl)}"/>`);
    lines.push(`    </asset>`);
  }

  lines.push(
    `    <effect id="r4" name="Basic Title" uid=".../Titles.localized/Bumper:Opener.localized/Basic Title.localized/Basic Title.moti"/>`,
  );
  lines.push(`  </resources>`);

  lines.push(`  <library location="file:///screenforge/${encodeURIComponent(project.id)}.fcpbundle/">`);
  lines.push(`    <event name="${escapeXml(project.name)}">`);
  lines.push(`      <project name="${escapeXml(project.name)}">`);
  lines.push(
    `        <sequence format="r1" duration="${msToFcpxmlTime(totalTimelineMs, fps)}" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">`,
  );
  lines.push(`          <spine>`);

  const segments = [...project.videoSegments].sort((a, b) => a.startMs - b.startMs);
  const remappedCaptions = remapCaptionsForSegments(project.audio.captions, segments);

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const segDurMs = Math.max(50, seg.endMs - seg.startMs);
    const clipName = seg.label ?? `Segment ${i + 1}`;

    lines.push(
      `            <asset-clip ref="r2" name="${escapeXml(clipName)}" offset="${msToFcpxmlTime(seg.startMs, fps)}" start="${msToFcpxmlTime(seg.sourceInMs, fps)}" duration="${msToFcpxmlTime(segDurMs, fps)}" format="r1" tcFormat="NDF">`,
    );

    // Emit spring camera transform keyframes sampled along this segment
    const kfTimes: number[] = [];
    for (let t = seg.startMs; t < seg.endMs; t += keyframeStepMs) {
      kfTimes.push(t);
    }
    kfTimes.push(seg.endMs);

    const posKeyframes: string[] = [];
    const scaleKeyframes: string[] = [];
    let hasNonIdentityZoom = false;

    for (const tlMs of kfTimes) {
      const state = evaluateCameraAt(project, tlMs);
      if (state.scale > 1.01) hasNonIdentityZoom = true;
      // FCPXML transform position in stage coordinates relative to center (0 0)
      const shiftX = (0.5 - state.cx) * dims.width * state.scale * 0.1;
      const shiftY = (state.cy - 0.5) * dims.height * state.scale * 0.1;
      const kfSourceMs = seg.sourceInMs + (tlMs - seg.startMs) * seg.speed;
      const kfTimeAttr = msToFcpxmlTime(kfSourceMs, fps);
      posKeyframes.push(
        `                    <keyframe time="${kfTimeAttr}" value="${round3(shiftX)} ${round3(shiftY)}"/>`,
      );
      scaleKeyframes.push(
        `                    <keyframe time="${kfTimeAttr}" value="${round3(state.scale)} ${round3(state.scale)}"/>`,
      );
    }

    if (hasNonIdentityZoom) {
      lines.push(`              <adjust-transform position="0 0" scale="1 1" anchor="0 0">`);
      lines.push(`                <param name="position">`);
      lines.push(`                  <keyframeAnimation>`);
      lines.push(...posKeyframes);
      lines.push(`                  </keyframeAnimation>`);
      lines.push(`                </param>`);
      lines.push(`                <param name="scale">`);
      lines.push(`                  <keyframeAnimation>`);
      lines.push(...scaleKeyframes);
      lines.push(`                  </keyframeAnimation>`);
      lines.push(`                </param>`);
      lines.push(`              </adjust-transform>`);
    }

    if (Math.abs(seg.speed - 1) > 0.001) {
      const sourceSpanMs = segDurMs * seg.speed;
      lines.push(`              <timeMap>`);
      lines.push(`                <timept time="0s" value="${msToFcpxmlTime(seg.sourceInMs, fps)}" interp="linear"/>`);
      lines.push(
        `                <timept time="${msToFcpxmlTime(segDurMs, fps)}" value="${msToFcpxmlTime(seg.sourceInMs + sourceSpanMs, fps)}" interp="linear"/>`,
      );
      lines.push(`              </timeMap>`);
    }

    if (seg.muted) {
      lines.push(`              <adjust-volume amount="-96dB"/>`);
    }

    // Attach zoom & keystroke markers inside the first matching segment
    for (const z of project.zoomClips) {
      const tlStart = mapSourceToTimelineMs(segments, z.startMs);
      if (tlStart !== null && tlStart >= seg.startMs && tlStart <= seg.endMs) {
        const localSourceMs = seg.sourceInMs + (tlStart - seg.startMs) * seg.speed;
        const note = `${z.label ?? "Auto-Zoom"} (${z.scale.toFixed(2)}x · ${z.springPreset})`;
        lines.push(
          `              <marker start="${msToFcpxmlTime(localSourceMs, fps)}" duration="${fd.str}" value="${escapeXml(note)}"/>`,
        );
      }
    }

    for (const k of project.keystrokes) {
      const tlStart = mapSourceToTimelineMs(segments, k.startMs);
      if (tlStart !== null && tlStart >= seg.startMs && tlStart <= seg.endMs) {
        const localSourceMs = seg.sourceInMs + (tlStart - seg.startMs) * seg.speed;
        const note = `HUD [${k.keys.join("+")}] ${k.label}`;
        lines.push(
          `              <marker start="${msToFcpxmlTime(localSourceMs, fps)}" duration="${fd.str}" value="${escapeXml(note)}"/>`,
        );
      }
    }

    // Attach connected Webcam PiP clip on lane="1" and captions on lane="2" on primary segment 0
    if (i === 0) {
      if (webcamUrl) {
        const pipScale = Math.round((project.webcam.sizePct / 100) * 1000) / 1000;
        const xSign = project.webcam.corner.includes("left") ? -1 : 1;
        const ySign = project.webcam.corner.includes("top") ? 1 : -1;
        const pipX = round3(xSign * dims.width * 0.036);
        const pipY = round3(ySign * dims.height * 0.034);
        lines.push(
          `              <asset-clip ref="r3" lane="1" name="Webcam PiP" offset="${msToFcpxmlTime(seg.sourceInMs, fps)}" start="0s" duration="${msToFcpxmlTime(totalTimelineMs, fps)}" format="r1">`,
        );
        lines.push(
          `                <adjust-transform position="${pipX} ${pipY}" scale="${pipScale} ${pipScale}"/>`,
        );
        lines.push(`              </asset-clip>`);
      }

      for (let cIdx = 0; cIdx < remappedCaptions.length; cIdx++) {
        const cue = remappedCaptions[cIdx]!;
        const cueDur = Math.max(100, cue.endMs - cue.startMs);
        const styleId = `ts-${cIdx + 1}`;
        lines.push(
          `              <title ref="r4" lane="2" name="Caption ${cIdx + 1}" offset="${msToFcpxmlTime(seg.sourceInMs + cue.startMs, fps)}" start="0s" duration="${msToFcpxmlTime(cueDur, fps)}">`,
        );
        lines.push(`                <text>`);
        lines.push(`                  <text-style ref="${styleId}">${escapeXml(cue.text)}</text-style>`);
        lines.push(`                </text>`);
        lines.push(
          `                <text-style-def id="${styleId}"><text-style font="SF Pro Display" fontSize="46" fontColor="1 1 1 1" alignment="center"/></text-style-def>`,
        );
        lines.push(`              </title>`);
      }
    }

    lines.push(`            </asset-clip>`);
  }

  lines.push(`          </spine>`);
  lines.push(`        </sequence>`);
  lines.push(`      </project>`);
  lines.push(`    </event>`);
  lines.push(`  </library>`);
  lines.push(`</fcpxml>`);
  lines.push("");

  return lines.join("\n");
}
