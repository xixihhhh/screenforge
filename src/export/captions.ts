/**
 * SRT & WebVTT subtitle caption exporters + timeline-cut remapper.
 * 100% browser-safe — zero Node imports.
 */
import { type CaptionCue, type VideoSegment } from "../types/project.js";
import { mapSourceToTimelineMs } from "../engine/timeline.js";

function pad2(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(2, "0");
}

function pad3(n: number): string {
  return String(Math.floor(Math.max(0, n))).padStart(3, "0");
}

export function formatSrtTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)},${pad3(millis)}`;
}

export function formatVttTimestamp(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const hours = Math.floor(safe / 3_600_000);
  const minutes = Math.floor((safe % 3_600_000) / 60_000);
  const seconds = Math.floor((safe % 60_000) / 1000);
  const millis = safe % 1000;
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

/**
 * Remaps source-time captions onto edited timeline positions (e.g., after Auto Silence Cut).
 */
export function remapCaptionsForSegments(
  captions: readonly CaptionCue[],
  segments: readonly VideoSegment[],
): CaptionCue[] {
  if (segments.length === 0) return captions.map((c) => ({ ...c }));
  const segList = [...segments].sort((a, b) => a.startMs - b.startMs);
  const remapped: CaptionCue[] = [];

  for (const cue of captions) {
    if (!cue.text.trim()) continue;
    const mappedStart = mapSourceToTimelineMs(segList, cue.startMs);
    const mappedEnd = mapSourceToTimelineMs(segList, cue.endMs);

    if (mappedStart !== null && mappedEnd !== null && mappedEnd > mappedStart) {
      remapped.push({
        ...cue,
        startMs: Math.round(mappedStart),
        endMs: Math.round(mappedEnd),
      });
      continue;
    }

    // Handle captions that partially overlap kept segments
    for (const seg of segList) {
      const segSourceOut = seg.sourceInMs + (seg.endMs - seg.startMs) * seg.speed;
      const overlapIn = Math.max(cue.startMs, seg.sourceInMs);
      const overlapOut = Math.min(cue.endMs, segSourceOut);
      if (overlapOut - overlapIn >= 120) {
        const tlStart = seg.startMs + (overlapIn - seg.sourceInMs) / seg.speed;
        const tlEnd = seg.startMs + (overlapOut - seg.sourceInMs) / seg.speed;
        remapped.push({
          ...cue,
          id: `${cue.id}-${seg.id}`,
          startMs: Math.round(tlStart),
          endMs: Math.round(tlEnd),
        });
      }
    }
  }

  return remapped.sort((a, b) => a.startMs - b.startMs);
}

/**
 * Exports standard SubRip (.srt) captions.
 */
export function exportSrt(
  captions: readonly CaptionCue[],
  segments?: readonly VideoSegment[],
): string {
  const cues = segments ? remapCaptionsForSegments(captions, segments) : [...captions];
  const sorted = cues
    .filter((c) => c.endMs > c.startMs && c.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  return sorted
    .map((cue, idx) => {
      const line = cue.text.trim();
      return `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${line}`;
    })
    .join("\n\n")
    .concat(sorted.length > 0 ? "\n" : "");
}

/**
 * Exports standard WebVTT (.vtt) captions.
 */
export function exportVtt(
  captions: readonly CaptionCue[],
  segments?: readonly VideoSegment[],
): string {
  const cues = segments ? remapCaptionsForSegments(captions, segments) : [...captions];
  const sorted = cues
    .filter((c) => c.endMs > c.startMs && c.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  const body = sorted
    .map((cue) => {
      const prefix = cue.speaker ? `<v ${cue.speaker}>` : "";
      return `${formatVttTimestamp(cue.startMs)} --> ${formatVttTimestamp(cue.endMs)}\n${prefix}${cue.text.trim()}`;
    })
    .join("\n\n");

  return body ? `WEBVTT\n\n${body}\n` : "WEBVTT\n";
}
