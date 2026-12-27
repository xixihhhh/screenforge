import { useState, type PointerEvent } from "react";
import {
  type CameraFrameState, type RedactionMask, type ScreenForgeProject, clamp, sourceMaskBounds,
} from "../../../src/browser-engine.js";
import type { StageFrameLayout } from "../canvas/stage-renderer.js";
import type { Locale } from "../i18n.js";

interface PanelProps {
  project: ScreenForgeProject;
  locale: Locale;
  selecting: boolean;
  onToggle: () => void;
  onChange: (masks: RedactionMask[]) => void;
}

export function SourceMasks({ project, locale, selecting, onToggle, onChange }: PanelProps) {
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
        const rect = sourceMaskBounds(mask, width, height);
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
        return <details className="mask-row" key={mask.id}>
          <summary>{zh ? "遮挡" : "Mask"} {index + 1} · {rect.width} × {rect.height} px</summary>
          <div className="mask-fields">
            {field(zh ? "左侧 px" : "Left px", rect.x, 0, width - rect.width, n => update({ x: n / width }))}
            {field(zh ? "顶部 px" : "Top px", rect.y, 0, height - rect.height, n => update({ y: n / height }))}
            {field(zh ? "宽度 px" : "Width px", rect.width, 1, width - rect.x, n => update({ width: n / width }))}
            {field(zh ? "高度 px" : "Height px", rect.height, 1, height - rect.y, n => update({ height: n / height }))}
            {field(zh ? "原片起点 ms" : "Source in ms", start, 0, end - 1, n => update({ startMs: n }))}
            {field(zh ? "原片终点 ms" : "Source out ms", end, start + 1, durationMs, n => update({ endMs: n }))}
          </div>
          <button type="button" className="btn btn-sm btn-danger" onClick={() => {
            if (window.confirm(zh ? "移除后，这块原画面将重新可见。确认移除？" : "Remove this mask and reveal the original area?")) {
              onChange(masks.filter(m => m.id !== mask.id));
            }
          }}>{zh ? "移除遮挡" : "Remove mask"}</button>
        </details>;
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
  onAdd: (mask: RedactionMask) => void;
}

export function MaskSelection({ frame, layout, width, height, onAdd }: SelectionProps) {
  const [drag, setDrag] = useState<{ from: Point; to: Point; id: number } | null>(null);
  const { viewport } = frame;
  const pct = (n: number) => `${n * 100}%`;
  return <div className="mask-selection" data-testid="mask-selection" style={{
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
      if (from.x === to.x || from.y === to.y) return;
      onAdd({
        id: crypto.randomUUID(),
        x: viewport.x + Math.min(from.x, to.x) * viewport.width,
        y: viewport.y + Math.min(from.y, to.y) * viewport.height,
        width: Math.abs(from.x - to.x) * viewport.width,
        height: Math.abs(from.y - to.y) * viewport.height,
      });
    }}>
    {drag && <span style={{
      left: pct(Math.min(drag.from.x, drag.to.x)), top: pct(Math.min(drag.from.y, drag.to.y)),
      width: pct(Math.abs(drag.from.x - drag.to.x)), height: pct(Math.abs(drag.from.y - drag.to.y)),
    }} />}
  </div>;
}
