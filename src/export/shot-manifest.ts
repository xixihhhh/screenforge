/**
 * Cross-Repo Unified `shot-manifest.json` v1.0 Exporter.
 *
 * Visual shots and subtitle timing for `xixihhhh/cutbridge`, `xixihhhh/clipforge`, and `xixihhhh/hotclip`:
 * - Top-level `schema_version: "1.0"`, `source_tool: "screenforge"`, `fps`, `aspect_ratio`,
 *   `tracks[]`, and `shots[]` conforming strictly to the v1.0 primary-visual-shots contract.
 * - Preserves ScreenForge stage styling, spring zoom keyframes, webcam PiP,
 *   keystroke HUD badges, and silence-cut telemetry under `metadata.screenforge`.
 *
 * 100% browser-safe — zero Node imports.
 */
import { type ScreenForgeProject } from "../types/project.js";
import { computeTimeSaved } from "../engine/timeline.js";
import { remapCaptionsForSegments } from "./captions.js";

export type ShotManifestTrackKind = "video" | "audio" | "subtitle" | "overlay";

export interface ShotManifestTrack {
  id: string;
  kind: ShotManifestTrackKind;
  name?: string;
  label?: string;
  role?: string;
  uri?: string;
  volume?: number;
  muted?: boolean;
  language?: string;
  metadata?: Record<string, unknown>;
}

export interface ShotManifestSubtitle {
  start_s: number;
  end_s: number;
  text: string;
  speaker?: string;
  language?: string;
}

export interface ShotManifestShot {
  id: string;
  title: string;
  track_id: string;
  kind: "video";
  metadata: Record<string, unknown>;
  source_uri: string;
  source_in_s: number;
  source_out_s: number;
  timeline_in_s: number;
  timeline_out_s: number;
  speed: number;
  transition_in: string | null;
  transition_out: string | null;
  prompt: string | null;
  hook: string | null;
  score: number | null;
  subtitles: ShotManifestSubtitle[];
}

export interface UnifiedShotManifest {
  schema_version: "1.0";
  source: "screenforge";
  source_tool: "screenforge";
  generated_at: string;
  project_id: string;
  title: string;
  fps: number;
  aspect_ratio: string;
  tracks: ShotManifestTrack[];
  shots: ShotManifestShot[];
  metadata: Record<string, unknown>;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function exportShotManifest(project: ScreenForgeProject): UnifiedShotManifest {
  const segments = [...project.videoSegments].sort((a, b) => a.startMs - b.startMs);
  const sourceUri = project.source.videoPath ?? `screenforge://${project.id}/capture.mp4`;
  const remappedCaptions = remapCaptionsForSegments(project.audio.captions, segments);
  const timeSaved = computeTimeSaved(project.source.durationMs, segments);

  const tracks: ShotManifestTrack[] = [
    {
      id: "track-video-main",
      kind: "video",
      name: "Screen Capture",
      role: "primary",
      uri: sourceUri,
      metadata: {
        width: project.source.width,
        height: project.source.height,
        zoomClipCount: project.zoomClips.length,
      },
    },
    {
      id: "track-audio-main",
      kind: "audio",
      name: "Voiceover & System Audio",
      role: "voiceover",
      uri: project.audio.sourcePath ?? sourceUri,
      volume: project.audio.volume,
      muted: project.audio.muted,
      metadata: {
        sampleRate: project.audio.sampleRate,
        silenceCutEnabled: project.audio.silenceCutEnabled,
        silenceRegionCount: project.audio.silenceRegions.length,
      },
    },
  ];

  if (project.webcam.enabled) {
    tracks.push({
      id: "track-overlay-webcam",
      kind: "overlay",
      name: "Webcam PiP",
      role: "pip",
      uri: project.source.webcamPath ?? `screenforge://${project.id}/webcam.mp4`,
      metadata: {
        corner: project.webcam.corner,
        shape: project.webcam.shape,
        sizePct: project.webcam.sizePct,
        shrinkOnZoom: project.webcam.shrinkOnZoom,
      },
    });
  }

  if (project.keystrokes.length > 0) {
    tracks.push({
      id: "track-overlay-keystrokes",
      kind: "overlay",
      name: "Keystroke HUD",
      role: "hud",
      metadata: {
        count: project.keystrokes.length,
      },
    });
  }

  if (remappedCaptions.length > 0) {
    tracks.push({
      id: "track-subtitle-captions",
      kind: "subtitle",
      name: "Captions",
      language: "en",
    });
  }

  const shots: ShotManifestShot[] = segments.map((seg, idx) => {
    const durMs = seg.endMs - seg.startMs;
    const sourceOutMs = seg.sourceInMs + durMs * seg.speed;

    // Attach overlapping subtitles to this shot
    const shotSubtitles: ShotManifestSubtitle[] = remappedCaptions
      .filter((c) => c.endMs > seg.startMs && c.startMs < seg.endMs)
      .map((c) => ({
        start_s: round3(Math.max(seg.startMs, c.startMs) / 1000),
        end_s: round3(Math.min(seg.endMs, c.endMs) / 1000),
        text: c.text,
        ...(c.speaker ? { speaker: c.speaker } : {}),
      }));

    // Summarize any zoom beats inside this shot for downstream AI editing tools
    const overlappingZooms = project.zoomClips.filter(
      (z) => z.endMs > seg.sourceInMs && z.startMs < sourceOutMs,
    );
    const hookText =
      overlappingZooms.length > 0
        ? overlappingZooms.map((z) => `${z.label ?? "Zoom"} ${z.scale}x`).join(" -> ")
        : null;

    return {
      id: seg.id || `shot-${idx + 1}`,
      title: seg.label ?? `Segment ${idx + 1}`,
      track_id: "track-video-main",
      kind: "video",
      metadata: { screenforge: { muted: seg.muted } },
      source_uri: sourceUri,
      source_in_s: round3(seg.sourceInMs / 1000),
      source_out_s: round3(sourceOutMs / 1000),
      timeline_in_s: round3(seg.startMs / 1000),
      timeline_out_s: round3(seg.endMs / 1000),
      speed: seg.speed,
      transition_in: null,
      transition_out: null,
      prompt: project.description ?? null,
      hook: hookText,
      score: null,
      subtitles: shotSubtitles,
    };
  });

  return {
    schema_version: "1.0",
    source: "screenforge",
    source_tool: "screenforge",
    generated_at: new Date().toISOString(),
    project_id: project.id,
    title: project.name,
    fps: project.source.fps,
    aspect_ratio: project.stage.aspectRatio,
    tracks,
    shots,
    metadata: {
      screenforge: {
        schemaVersion: project.schemaVersion,
        stage: project.stage,
        zoomClips: project.zoomClips,
        webcam: project.webcam,
        keystrokes: project.keystrokes,
        silenceRegions: project.audio.silenceRegions,
        timeSaved,
      },
    },
  };
}
