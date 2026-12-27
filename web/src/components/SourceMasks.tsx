import { useState, type PointerEvent } from "react";
import {
  type CameraFrameState, type RedactionMask, type ScreenForgeProject, clamp, sourceMaskBounds, mapTimelineToSourceMs,
} from "../../../src/browser-engine.js";
import type { StageFrameLayout } from "../canvas/stage-renderer.js";
import type { Locale } from "../i18n.js";

type MaskRange = { startMs: number; endMs: number };
type Grip = "start" | "move" | "end";

function MaskLane({ duration, range, sourceMs, zh, onCommit }: {
  duration: number; range: MaskRange; sourceMs: number; zh: boolean; onCommit: (range: MaskRange) => void;
}) {
  const [drag, setDrag] = useState<{ grip: Grip; id: number; from: number; draft: MaskRange } | null>(null);
  const { startMs, endMs } = drag?.draft ?? range;
  const pct = (time: number) => `${100 * clamp(time / duration, 0, 1)}%`;
  const shift = (grip: Grip, delta: number): MaskRange => {
    const { startMs: a, endMs: b } = range;
    if (grip === "start") return { startMs: clamp(a + delta, 0, b - 1), endMs: b };
    if (grip === "end") return { startMs: a, endMs: clamp(b + delta, a + 1, duration) };
    const move = clamp(delta, -a, duration - b);
    return { startMs: a + move, endMs: b + move };
  };
  const change = (event: PointerEvent<HTMLDivElement>) =>
    shift(drag!.grip, Math.round((event.clientX - drag!.from) * duration / event.currentTarget.getBoundingClientRect().width));
  const names = zh ? ["调整起点", "移动时间段", "调整终点"] : ["Trim start", "Move interval", "Trim end"];
  return <div className="mask-range">
    <div className="tabular mask-clock">
      <span>{zh ? "原片" : "Source"} · {(startMs / 1000).toFixed(3)}–{(endMs / 1000).toFixed(3)} s</span>
      <span>{(duration / 1000).toFixed(2)} s</span>
    </div>
    <div className="mask-lane" data-testid="mask-lane"
      onPointerDown={event => {
        const grip = (event.target as HTMLElement).closest("button")?.dataset.grip as Grip | undefined;
        if (!grip || event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ grip, id: event.pointerId, from: event.clientX, draft: range });
      }}
      onPointerMove={event => {
        if (drag?.id === event.pointerId) setDrag({ ...drag, draft: change(event) });
      }}
      onLostPointerCapture={() => setDrag(null)}
      onPointerCancel={() => setDrag(null)}
      onPointerUp={event => {
        if (event.pointerId !== drag?.id) return;
        const next = change(event);
        if (next.startMs !== range.startMs || next.endMs !== range.endMs) onCommit(next);
        setDrag(null);
      }}>
      <div className="mask-interval" style={{ left: pct(startMs), width: pct(endMs - startMs) }}>
        {(["start", "move", "end"] as const).map((grip, i) => (
          <button type="button" key={grip} data-grip={grip} aria-label={names[i]} title={names[i]}
            onKeyDown={e => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              e.stopPropagation();
              onCommit(shift(grip, (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 100 : 10)));
            }} />
        ))}
      </div>
      <i style={{ left: pct(sourceMs) }} />
    </div>
  </div>;
}

// Return the midpoint of a visible source interval after cuts and retiming.
function previewTime(project: ScreenForgeProject, start: number, end: number) {
  for (const seg of project.videoSegments) {
    const a = Math.max(start, seg.sourceInMs);
    const b = Math.min(end, seg.sourceInMs + (seg.endMs - seg.startMs) * seg.speed);
    if (a < b) return seg.startMs + ((a + b) / 2 - seg.sourceInMs) / seg.speed;
  }
  return null;
}

export interface MaskPreviewProps {
  playheadMs: number;
  movingMaskId: string | null;
  onMaskPreview: (ms: number, moveId?: string) => void;
}

interface PanelProps extends MaskPreviewProps {
  project: ScreenForgeProject;
  locale: Locale;
  selecting: boolean;
  onToggle: () => void;
  onChange: (masks: RedactionMask[]) => void;
}

export function SourceMasks({ project, locale, selecting, onToggle, onChange, playheadMs, movingMaskId, onMaskPreview }: PanelProps) {
  const zh = locale === "zh";
  const masks = project.redactionMasks ?? [];
  const { width, height, durationMs } = project.source;
  return (
    <div className="field-section" data-testid="source-masks">
      <div className="section-label">
        <span>{zh ? "源画面遮挡" : "Source masks"}{masks.length ? ` · ${masks.length}` : ""}</span>
        <button type="button" className="btn btn-sm" data-testid="draw-mask" aria-pressed={selecting} onClick={onToggle}>
          {selecting ? (zh ? "取消" : "Cancel") : (zh ? "框选区域" : "Draw mask")}
        </button>
      </div>
      {selecting && <div className="mask-guidance" role="status">
        {zh ? "在预览上拖框，默认遮挡全片。压缩画面建议向外多留 8 像素并检查边缘。" : "Drag over the preview to mask the whole recording. Allow an extra 8 px around compressed edges and check the result."}
        <button type="button" className="btn btn-sm" onClick={() => {
          onChange([...masks, { id: crypto.randomUUID(), x: 0, y: 0, width: 1, height: 1 }]);
        }}>{zh ? "遮挡整个画面" : "Cover full frame"}</button>
      </div>}
      {masks.map((mask, index) => {
        const rect = sourceMaskBounds({ ...mask, paddingPx: 0 }, width, height);
        const visible = previewTime(project, mask.startMs ?? 0, mask.endMs ?? durationMs);
        const moving = mask.id === movingMaskId;
        const update = (patch: Partial<RedactionMask>) => onChange(masks.map(m => m.id === mask.id ? { ...m, ...patch } : m));
        const start = mask.startMs ?? 0;
        const end = mask.endMs ?? durationMs;
        const field = (name: string, value: number, min: number, max: number, change: (n: number) => void) => (
          <label key={name + value}>{name}
            <input type="number" className="tabular" min={min} max={max} step={1} defaultValue={value}
              onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
              onBlur={e => {
                const n = e.currentTarget.valueAsNumber;
                if (!Number.isInteger(n) || n < min || n > max) e.currentTarget.value = String(value);
                else if (n !== value) change(n);
              }} />
          </label>
        );
        return <div className="mask-row" key={mask.id}>
          <details>
          <summary>{zh ? "遮挡" : "Mask"} {index + 1} · {rect.width} × {rect.height} px</summary>
          <div className="mask-fields">
            {field(zh ? "左侧 px" : "Left px", rect.x, 0, width - rect.width, n => update({ x: n / width }))}
            {field(zh ? "顶部 px" : "Top px", rect.y, 0, height - rect.height, n => update({ y: n / height }))}
            {field(zh ? "宽度 px" : "Width px", rect.width, 1, width - rect.x, n => update({ width: n / width }))}
            {field(zh ? "高度 px" : "Height px", rect.height, 1, height - rect.y, n => update({ height: n / height }))}
            {field(zh ? "原片起点 ms" : "Source in ms", start, 0, end - 1, n => update({ startMs: n }))}
            {field(zh ? "原片终点 ms" : "Source out ms", end, start + 1, durationMs, n => update({ endMs: n }))}
            {field(zh ? "外扩留边 px" : "Margin px", mask.paddingPx ?? 0, 0, 32768, n => update({ paddingPx: n }))}
          </div>
          </details>
          <MaskLane duration={durationMs} range={{ startMs: start, endMs: end }} zh={zh}
            sourceMs={mapTimelineToSourceMs(project.videoSegments, playheadMs)?.sourceMs ?? 0} onCommit={update} />
          <div className="mask-actions">
          <button type="button" className="btn btn-sm" data-testid="mask-preview" disabled={visible === null}
            onClick={() => onMaskPreview(visible!)}>{zh ? "预演" : "Preview"}</button>
          <button type="button" className="btn btn-sm" data-testid="mask-move" aria-pressed={moving} disabled={visible === null}
            onClick={() => onMaskPreview(visible!, moving ? undefined : mask.id)}>
            {moving ? (zh ? "取消" : "Cancel") : (zh ? "移动" : "Move")}</button>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => {
            if (window.confirm(zh ? "移除后，这块原画面将重新可见。确认移除？" : "Remove this mask and reveal the original area?")) {
              onChange(masks.filter(m => m.id !== mask.id));
            }
          }}>{zh ? "移除" : "Remove"}</button>
          </div>
          {visible === null && <span>{zh ? "这段原片已剪掉" : "This interval was cut from the timeline."}</span>}
          {moving && <span>{zh ? "在预览中拖动选框，松开应用。" : "Drag the selection in the preview. Release to apply."}</span>}
        </div>;
      })}
    </div>
  );
}

type Point = { x: number; y: number };
function relativePoint(event: PointerEvent<HTMLDivElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect();
  return {
    x: clamp((event.clientX - bounds.left) / bounds.width, 0, 1),
    y: clamp((event.clientY - bounds.top) / bounds.height, 0, 1),
  };
}

interface SelectionProps {
  frame: CameraFrameState;
  layout: StageFrameLayout;
  width: number;
  height: number;
  moving?: RedactionMask;
  onAdd: (mask: RedactionMask) => void;
}

export function MaskSelection({ frame, layout, width, height, moving, onAdd }: SelectionProps) {
  const [drag, setDrag] = useState<{ from: Point; to: Point; id: number } | null>(null);
  const { viewport } = frame;
  const moved = (mask: RedactionMask, from: Point, to: Point) => ({
    ...mask,
    x: clamp(mask.x + (to.x - from.x) * viewport.width, 0, 1 - mask.width),
    y: clamp(mask.y + (to.y - from.y) * viewport.height, 0, 1 - mask.height),
  });
  const outline = moving && drag ? moved(moving, drag.from, drag.to) : moving;
  const pct = (n: number) => `${n * 100}%`;
  return <div className="mask-selection" data-testid="mask-selection" style={{
    cursor: moving ? "move" : "crosshair", overflow: "hidden",
    left: pct(layout.contentX / width), top: pct(layout.contentY / height),
    width: pct(layout.contentW / width), height: pct(layout.contentH / height),
  }}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      const from = relativePoint(event);
      setDrag({ from, to: from, id: event.pointerId });
    }}
    onPointerMove={event => {
      if (drag?.id === event.pointerId) setDrag({ ...drag, to: relativePoint(event) });
    }}
    onPointerCancel={() => setDrag(null)}
    onLostPointerCapture={() => setDrag(null)}
    onPointerUp={event => {
      if (!drag || drag.id !== event.pointerId) return;
      const { from } = drag;
      const to = relativePoint(event);
      setDrag(null);
      if (moving) {
        onAdd(moved(moving, from, to));
        return;
      }
      if (from.x === to.x || from.y === to.y) return;
      onAdd({
        id: crypto.randomUUID(),
        x: viewport.x + Math.min(from.x, to.x) * viewport.width,
        y: viewport.y + Math.min(from.y, to.y) * viewport.height,
        width: Math.abs(from.x - to.x) * viewport.width,
        height: Math.abs(from.y - to.y) * viewport.height,
      });
    }}>
    {outline ? <span data-testid="moving-mask" style={{
      left: pct((outline.x - viewport.x) / viewport.width), top: pct((outline.y - viewport.y) / viewport.height),
      width: pct(outline.width / viewport.width), height: pct(outline.height / viewport.height),
    }} /> : drag && <span style={{
      left: pct(Math.min(drag.from.x, drag.to.x)), top: pct(Math.min(drag.from.y, drag.to.y)),
      width: pct(Math.abs(drag.from.x - drag.to.x)), height: pct(Math.abs(drag.from.y - drag.to.y)),
    }} />}
  </div>;
}
