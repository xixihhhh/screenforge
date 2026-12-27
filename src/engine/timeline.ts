/**
 * Non-destructive NLE multi-track timeline math & edit operations.
 * 100% pure & browser-safe.
 */
import {
  type ScreenForgeProject,
  type SilenceRegion,
  type VideoSegment,
  type ZoomClip,
  clamp,
} from "../types/project.js";

export interface TimelineSourceMapping {
  sourceMs: number;
  segment: VideoSegment;
  segmentIndex: number;
  muted: boolean;
  speed: number;
}

export interface TimeSavedReport {
  sourceDurationMs: number;
  editedDurationMs: number;
  savedMs: number;
  savedPct: number;
}

export function getSegmentsDurationMs(segments: VideoSegment[]): number {
  if (segments.length === 0) return 0;
  let maxEnd = 0;
  for (const seg of segments) {
    if (seg.endMs > maxEnd) maxEnd = seg.endMs;
  }
  return maxEnd;
}

export function getTimelineDurationMs(project: Pick<ScreenForgeProject, "videoSegments" | "source">): number {
  const segDur = getSegmentsDurationMs(project.videoSegments);
  return segDur > 0 ? segDur : project.source.durationMs;
}

export function mapTimelineToSourceMs(
  segments: VideoSegment[],
  timelineMs: number,
): TimelineSourceMapping | null {
  if (segments.length === 0) return null;
  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  const t = Math.max(0, timelineMs);

  for (let i = 0; i < sorted.length; i++) {
    const seg = sorted[i]!;
    const isLast = i === sorted.length - 1;
    if (t >= seg.startMs && (t < seg.endMs || (isLast && t <= seg.endMs))) {
      const localMs = clamp(t - seg.startMs, 0, seg.endMs - seg.startMs);
      const sourceMs = seg.sourceInMs + localMs * seg.speed;
      return {
        sourceMs,
        segment: seg,
        segmentIndex: i,
        muted: seg.muted,
        speed: seg.speed,
      };
    }
  }

  // If beyond last segment, clamp to last segment end
  const last = sorted[sorted.length - 1]!;
  return {
    sourceMs: last.sourceInMs + (last.endMs - last.startMs) * last.speed,
    segment: last,
    segmentIndex: sorted.length - 1,
    muted: last.muted,
    speed: last.speed,
  };
}

export function mapSourceToTimelineMs(
  segments: VideoSegment[],
  sourceMs: number,
): number | null {
  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  for (const seg of sorted) {
    const segSourceDur = (seg.endMs - seg.startMs) * seg.speed;
    const segSourceOut = seg.sourceInMs + segSourceDur;
    if (sourceMs >= seg.sourceInMs && sourceMs <= segSourceOut) {
      const offsetSource = sourceMs - seg.sourceInMs;
      return seg.startMs + offsetSource / seg.speed;
    }
  }
  return null;
}

/**
 * Re-packs segments contiguously starting at 0ms while preserving order & sourceInMs.
 */
export function packVideoSegments(segments: VideoSegment[]): VideoSegment[] {
  let cursorMs = 0;
  return segments
    .filter((s) => s.endMs > s.startMs)
    .map((s) => {
      const dur = Math.max(50, Math.round(s.endMs - s.startMs));
      const next: VideoSegment = {
        ...s,
        startMs: cursorMs,
        endMs: cursorMs + dur,
      };
      cursorMs += dur;
      return next;
    });
}

/**
 * Splits the segment containing `timelineMs` into two contiguous clips.
 */
export function splitVideoSegment(
  segments: VideoSegment[],
  timelineMs: number,
  minClipMs = 150,
): VideoSegment[] {
  const result: VideoSegment[] = [];
  let splitCount = 0;
  for (const seg of segments) {
    if (timelineMs > seg.startMs + minClipMs && timelineMs < seg.endMs - minClipMs) {
      splitCount += 1;
      const splitPoint = Math.round(timelineMs);
      const firstDur = splitPoint - seg.startMs;
      const left: VideoSegment = {
        ...seg,
        id: `${seg.id}-a`,
        endMs: splitPoint,
      };
      const right: VideoSegment = {
        ...seg,
        id: `${seg.id}-b`,
        startMs: splitPoint,
        sourceInMs: Math.round(seg.sourceInMs + firstDur * seg.speed),
      };
      result.push(left, right);
    } else {
      result.push({ ...seg });
    }
  }
  return splitCount > 0 ? result : segments.map((s) => ({ ...s }));
}

/**
 * Removes a video segment by ID and ripples subsequent segments closed (never empties track).
 */
export function removeVideoSegment(segments: VideoSegment[], segmentId: string): VideoSegment[] {
  if (segments.length <= 1) return segments.map((s) => ({ ...s }));
  const filtered = segments.filter((s) => s.id !== segmentId);
  if (filtered.length === 0) return segments.map((s) => ({ ...s }));
  return packVideoSegments(filtered);
}

/**
 * Trims a segment's in/out duration in timeline milliseconds and ripples subsequent segments.
 */
export function trimVideoSegment(
  segments: VideoSegment[],
  segmentId: string,
  trimStartDeltaMs: number,
  trimEndDeltaMs: number,
  minClipMs = 150,
): VideoSegment[] {
  const updated = segments.map((seg) => {
    if (seg.id !== segmentId) return { ...seg };
    const origDur = seg.endMs - seg.startMs;
    const clampedStartDelta = clamp(trimStartDeltaMs, -seg.sourceInMs / seg.speed, origDur - minClipMs);
    const remaining = origDur - clampedStartDelta;
    const clampedEndDelta = clamp(trimEndDeltaMs, -(remaining - minClipMs), 600_000);
    const newDur = Math.max(minClipMs, Math.round(remaining + clampedEndDelta));
    return {
      ...seg,
      sourceInMs: Math.max(0, Math.round(seg.sourceInMs + clampedStartDelta * seg.speed)),
      startMs: seg.startMs,
      endMs: seg.startMs + newDur,
    };
  });
  return packVideoSegments(updated);
}

/**
 * Generates non-destructive contiguous video segments skipping enabled silence regions.
 */
export function applySilenceRegionsToSegments(
  sourceDurationMs: number,
  silenceRegions: SilenceRegion[],
  paddingMs = 0,
): { segments: VideoSegment[]; report: TimeSavedReport } {
  const totalMs = Math.max(100, Math.round(sourceDurationMs));
  const activeCuts = silenceRegions
    .filter((r) => r.enabled && r.endMs > r.startMs)
    .map((r) => ({
      startMs: clamp(Math.round(r.startMs + paddingMs), 0, totalMs),
      endMs: clamp(Math.round(r.endMs - paddingMs), 0, totalMs),
    }))
    .filter((r) => r.endMs - r.startMs >= 80)
    .sort((a, b) => a.startMs - b.startMs);

  // Merge overlapping cut ranges
  const mergedCuts: Array<{ startMs: number; endMs: number }> = [];
  for (const cut of activeCuts) {
    const prev = mergedCuts[mergedCuts.length - 1];
    if (prev && cut.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, cut.endMs);
    } else {
      mergedCuts.push({ ...cut });
    }
  }

  const keptSourceRanges: Array<{ inMs: number; outMs: number }> = [];
  let cursor = 0;
  for (const cut of mergedCuts) {
    if (cut.startMs > cursor) {
      keptSourceRanges.push({ inMs: cursor, outMs: cut.startMs });
    }
    cursor = Math.max(cursor, cut.endMs);
  }
  if (cursor < totalMs) {
    keptSourceRanges.push({ inMs: cursor, outMs: totalMs });
  }

  if (keptSourceRanges.length === 0) {
    keptSourceRanges.push({ inMs: 0, outMs: totalMs });
  }

  let timelineCursor = 0;
  const segments: VideoSegment[] = keptSourceRanges.map((range, idx) => {
    const dur = Math.max(50, range.outMs - range.inMs);
    const seg: VideoSegment = {
      id: `seg-${idx + 1}`,
      startMs: timelineCursor,
      endMs: timelineCursor + dur,
      sourceInMs: range.inMs,
      muted: false,
      speed: 1,
      label: keptSourceRanges.length > 1 ? `Clip ${idx + 1}` : "Main Capture",
    };
    timelineCursor += dur;
    return seg;
  });

  const report = computeTimeSaved(totalMs, segments);
  return { segments, report };
}

export function restoreUneditedSegments(sourceDurationMs: number): VideoSegment[] {
  return [
    {
      id: "seg-1",
      startMs: 0,
      endMs: Math.max(100, Math.round(sourceDurationMs)),
      sourceInMs: 0,
      muted: false,
      speed: 1,
      label: "Main Capture",
    },
  ];
}

export function computeTimeSaved(
  sourceDurationMs: number,
  segments: VideoSegment[],
): TimeSavedReport {
  const src = Math.max(1, Math.round(sourceDurationMs));
  const edited = getSegmentsDurationMs(segments);
  const savedMs = Math.max(0, src - edited);
  const savedPct = Math.round((savedMs / src) * 1000) / 10;
  return {
    sourceDurationMs: src,
    editedDurationMs: edited,
    savedMs,
    savedPct,
  };
}

export function clampZoomClip(clip: ZoomClip, maxDurationMs: number): ZoomClip {
  const maxMs = Math.max(200, Math.round(maxDurationMs));
  const startMs = clamp(Math.round(clip.startMs), 0, maxMs - 100);
  const endMs = clamp(Math.round(clip.endMs), startMs + 100, maxMs);
  return {
    ...clip,
    startMs,
    endMs,
    scale: Math.round(clamp(clip.scale, 1.1, 3.5) * 100) / 100,
    focusX: Math.round(clamp(clip.focusX, 0, 1) * 10000) / 10000,
    focusY: Math.round(clamp(clip.focusY, 0, 1) * 10000) / 10000,
  };
}

export function normalizeZoomClips(clips: ZoomClip[], maxDurationMs: number): ZoomClip[] {
  return clips
    .map((c) => clampZoomClip(c, maxDurationMs))
    .sort((a, b) => a.startMs - b.startMs);
}

/**
 * Pure 1-click toggle for Auto Silence Cut: applies or restores non-destructive video segments
 * and returns both the updated project and exact time-saved telemetry.
 */
export function toggleProjectSilenceCut(
  project: ScreenForgeProject,
  enabled: boolean,
): { project: ScreenForgeProject; report: TimeSavedReport } {
  const { silenceCutSnapshot, ...audio } = project.audio;
  const original = (silenceCutSnapshot ?? project.videoSegments).map((segment) => ({ ...segment }));
  const originalDuration = getSegmentsDurationMs(original);
  const segments: VideoSegment[] = [];

  if (enabled) {
    const cuts = audio.silenceRegions
      .filter((region) => region.enabled && region.endMs > region.startMs)
      .sort((a, b) => a.startMs - b.startMs);
    let removedMs = 0;
    for (const clip of original) {
      // Intersect in source space. Convert endpoints relative to this clip
      // before rounding, so speed changes and overlapping cuts stay stable.
      const sourceOut = clip.sourceInMs + (clip.endMs - clip.startMs) * clip.speed;
      const offset = (sourceMs: number) => Math.round((sourceMs - clip.sourceInMs) / clip.speed);
      let inMs = clip.sourceInMs;
      let part = 0;
      const keepUntil = (outMs: number) => {
        const start = offset(inMs);
        const end = offset(outMs);
        if (end <= start) return;
        segments.push({
          ...clip,
          id: part++ === 0 ? clip.id : `${clip.id}-cut-${part}`,
          sourceInMs: inMs,
          startMs: clip.startMs + start - removedMs,
          endMs: clip.startMs + end - removedMs,
        });
      };
      for (const cut of cuts) {
        if (cut.startMs >= sourceOut) break;
        if (cut.endMs <= inMs) continue;
        const start = Math.max(inMs, cut.startMs);
        const end = Math.min(sourceOut, cut.endMs);
        keepUntil(start);
        removedMs += offset(end) - offset(start);
        inMs = end;
      }
      keepUntil(sourceOut);
    }
  }

  // An all-silent selection must never expand to the untrimmed source on
  // normalization. Keep the user's selection if there is nothing left.
  const result = segments.length ? segments : original;
  return {
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      videoSegments: result,
      audio: {
        ...audio,
        silenceCutEnabled: enabled,
        ...(enabled ? { silenceCutSnapshot: original.map((segment) => ({ ...segment })) } : {}),
      },
    },
    report: computeTimeSaved(originalDuration, result),
  };
}

