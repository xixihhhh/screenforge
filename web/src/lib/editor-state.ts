/**
 * Pure NLE Editor State & Undo/Redo History Engine for ScreenForge Studio.
 * 100% deterministic and unit-testable in Node or Browser.
 */
import {
  type KeystrokeClip,
  type ScreenForgeProject,
  type SpringPreset,
  type StageStyle,
  type StudioPresentationPatch,
  type WebcamPipTrack,
  type ZoomClip,
  applyAutoZoomToProject,
  applyStudioPresentation,
  clamp,
  clampZoomClip,
  defaultKeystrokeHudConfig,
  getTimelineDurationMs,
  mapTimelineToSourceMs,
  normalizeZoomClips,
  removeVideoSegment,
  splitVideoSegment,
  toggleProjectSilenceCut,
  trimVideoSegment,
} from "../../../src/browser-engine.js";

export interface EditorHistoryState {
  past: ScreenForgeProject[];
  present: ScreenForgeProject;
  future: ScreenForgeProject[];
}

export const MAX_HISTORY = 60;

export function createHistoryState(initial: ScreenForgeProject): EditorHistoryState {
  return {
    past: [],
    present: initial,
    future: [],
  };
}

export function commitProjectEdit(
  state: EditorHistoryState,
  updater: (prev: ScreenForgeProject) => ScreenForgeProject,
): EditorHistoryState {
  const next = updater(state.present);
  if (next === state.present) return state;
  const past = [...state.past, state.present];
  if (past.length > MAX_HISTORY) past.shift();
  return {
    past,
    present: {
      ...next,
      updatedAt: new Date().toISOString(),
    },
    future: [],
  };
}

/**
 * Replaces present without pushing history (ideal while dragging a handle at 60fps;
 * push the snapshot once on pointerdown via pushUndoCheckpoint).
 */
export function replaceProjectLive(
  state: EditorHistoryState,
  updater: (prev: ScreenForgeProject) => ScreenForgeProject,
): EditorHistoryState {
  const next = updater(state.present);
  if (next === state.present) return state;
  return {
    ...state,
    present: next,
  };
}

export function pushUndoCheckpoint(state: EditorHistoryState): EditorHistoryState {
  const past = [...state.past, state.present];
  if (past.length > MAX_HISTORY) past.shift();
  return {
    past,
    present: state.present,
    future: [],
  };
}

export function undoHistory(state: EditorHistoryState): EditorHistoryState {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1]!;
  return {
    past: state.past.slice(0, -1),
    present: previous,
    future: [state.present, ...state.future],
  };
}

export function redoHistory(state: EditorHistoryState): EditorHistoryState {
  if (state.future.length === 0) return state;
  const next = state.future[0]!;
  return {
    past: [...state.past, state.present],
    present: next,
    future: state.future.slice(1),
  };
}

export function addZoomClipAtPlayhead(
  project: ScreenForgeProject,
  timelineMs: number,
  options: { scale?: number; springPreset?: SpringPreset; focusX?: number; focusY?: number } = {},
): { project: ScreenForgeProject; createdId: string } {
  const mapping = mapTimelineToSourceMs(project.videoSegments, timelineMs);
  const sourceMs = mapping ? mapping.sourceMs : timelineMs;
  const maxMs = Math.max(500, project.source.durationMs);
  const startMs = clamp(Math.round(sourceMs - 200), 0, Math.max(0, maxMs - 500));
  const endMs = clamp(startMs + 1800, startMs + 400, maxMs);
  const createdId = `zoom-${Date.now().toString(36).slice(-4)}-${project.zoomClips.length + 1}`;
  const clip: ZoomClip = clampZoomClip(
    {
      id: createdId,
      startMs,
      endMs,
      scale: options.scale ?? 1.9,
      focusX: options.focusX ?? 0.5,
      focusY: options.focusY ?? 0.45,
      followCursor: true,
      springPreset: options.springPreset ?? "smooth",
      label: `Zoom #${project.zoomClips.length + 1}`,
    },
    maxMs,
  );
  return {
    createdId,
    project: {
      ...project,
      zoomClips: normalizeZoomClips([...project.zoomClips, clip], maxMs),
    },
  };
}

export function updateZoomClip(
  project: ScreenForgeProject,
  clipId: string,
  patch: Partial<ZoomClip>,
): ScreenForgeProject {
  const maxMs = Math.max(500, project.source.durationMs);
  const nextClips = project.zoomClips.map((clip) =>
    clip.id === clipId ? clampZoomClip({ ...clip, ...patch }, maxMs) : clip,
  );
  return {
    ...project,
    zoomClips: normalizeZoomClips(nextClips, maxMs),
  };
}

export function deleteZoomClip(project: ScreenForgeProject, clipId: string): ScreenForgeProject {
  return {
    ...project,
    zoomClips: project.zoomClips.filter((c) => c.id !== clipId),
  };
}

export function splitAtPlayhead(project: ScreenForgeProject, timelineMs: number): ScreenForgeProject {
  const nextSegments = splitVideoSegment(project.videoSegments, timelineMs);
  if (nextSegments.length === project.videoSegments.length) return project;
  return {
    ...project,
    videoSegments: nextSegments,
  };
}

export function deleteSegmentById(project: ScreenForgeProject, segmentId: string): ScreenForgeProject {
  const nextSegments = removeVideoSegment(project.videoSegments, segmentId);
  return {
    ...project,
    videoSegments: nextSegments,
  };
}

export function trimSegmentById(
  project: ScreenForgeProject,
  segmentId: string,
  trimStartDeltaMs: number,
  trimEndDeltaMs: number,
): ScreenForgeProject {
  return {
    ...project,
    videoSegments: trimVideoSegment(project.videoSegments, segmentId, trimStartDeltaMs, trimEndDeltaMs),
  };
}

export function setSegmentSpeed(
  project: ScreenForgeProject,
  segmentId: string,
  speed: number,
): ScreenForgeProject {
  const safeSpeed = clamp(speed, 0.5, 4);
  const nextSegments = project.videoSegments.map((seg) => {
    if (seg.id !== segmentId) return seg;
    const sourceSpan = (seg.endMs - seg.startMs) * seg.speed;
    const nextDur = Math.max(150, Math.round(sourceSpan / safeSpeed));
    return { ...seg, speed: safeSpeed, endMs: seg.startMs + nextDur };
  });
  let cursor = 0;
  const packed = nextSegments.map((s) => {
    const dur = Math.max(150, s.endMs - s.startMs);
    const out = { ...s, startMs: cursor, endMs: cursor + dur };
    cursor += dur;
    return out;
  });
  return { ...project, videoSegments: packed };
}

export function updateStageStyle(
  project: ScreenForgeProject,
  patch: Partial<StageStyle>,
): ScreenForgeProject {
  return {
    ...project,
    stage: {
      ...project.stage,
      ...patch,
    },
  };
}

export function applyStudioPresentationEdit(
  project: ScreenForgeProject,
  patch: StudioPresentationPatch,
): ScreenForgeProject {
  return applyStudioPresentation(project, patch);
}

export function updateWebcamTrack(
  project: ScreenForgeProject,
  patch: Partial<WebcamPipTrack>,
): ScreenForgeProject {
  return {
    ...project,
    webcam: {
      ...project.webcam,
      ...patch,
    },
  };
}

export function addCalloutAtPlayhead(
  project: ScreenForgeProject,
  timelineMs: number,
  keys: string[] = ["⌘", "K"],
  label = "Quick Action",
): ScreenForgeProject {
  const mapping = mapTimelineToSourceMs(project.videoSegments, timelineMs);
  const sourceMs = mapping ? mapping.sourceMs : timelineMs;
  const maxMs = Math.max(500, project.source.durationMs);
  const hud = project.stage.keystrokeHud ?? defaultKeystrokeHudConfig();
  const startMs = clamp(Math.round(sourceMs), 0, Math.max(0, maxMs - 300));
  const endMs = clamp(startMs + hud.displayMs, startMs + 300, maxMs);
  const nextClip: KeystrokeClip = {
    id: `key-${Date.now().toString(36).slice(-4)}`,
    startMs,
    endMs,
    keys,
    label,
    position: hud.position,
    variant: "callout",
  };
  return {
    ...project,
    keystrokes: [...project.keystrokes, nextClip].sort((a, b) => a.startMs - b.startMs),
  };
}

export function deleteKeystrokeClip(project: ScreenForgeProject, keyId: string): ScreenForgeProject {
  return {
    ...project,
    keystrokes: project.keystrokes.filter((k) => k.id !== keyId),
  };
}

export function toggleSilenceCutEdit(project: ScreenForgeProject): ScreenForgeProject {
  const nextEnabled = !project.audio.silenceCutEnabled;
  return toggleProjectSilenceCut(project, nextEnabled).project;
}

export function rerunAutoZoomEdit(project: ScreenForgeProject): ScreenForgeProject {
  return applyAutoZoomToProject(project).project;
}

export function clampPlayhead(project: ScreenForgeProject, ms: number): number {
  const dur = getTimelineDurationMs(project);
  return clamp(ms, 0, Math.max(100, dur));
}
