import { useEffect, useRef, useState } from "react";
import { type Locale, MESSAGES } from "../i18n.js";

interface PrivacyStats {
  externalBytes: number;
  externalRequests: number;
  sameOriginRequests: number;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function computeStats(): PrivacyStats {
  if (typeof window === "undefined" || typeof performance === "undefined") {
    return { externalBytes: 0, externalRequests: 0, sameOriginRequests: 0 };
  }
  const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  let externalBytes = 0;
  let externalRequests = 0;
  let sameOriginRequests = 0;
  const origin = window.location.origin;

  for (const entry of entries) {
    try {
      const url = new URL(entry.name, window.location.href);
      if (url.protocol === "data:" || url.protocol === "blob:") continue;
      if (url.origin === origin) {
        sameOriginRequests += 1;
      } else {
        externalRequests += 1;
        externalBytes += Math.max(0, entry.transferSize || entry.encodedBodySize || 0);
      }
    } catch {
      // ignore malformed URLs
    }
  }
  return { externalBytes, externalRequests, sameOriginRequests };
}

export function PrivacyAudit({ locale }: { locale: Locale }) {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<PrivacyStats>(() => computeStats());
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setStats(computeStats());
    if (typeof PerformanceObserver === "undefined") return;
    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver(() => {
        setStats(computeStats());
      });
      observer.observe({ type: "resource", buffered: true });
    } catch {
      // fallback polling not needed
    }
    return () => observer?.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const t = MESSAGES[locale];

  return (
    <div className="popover-anchor" ref={containerRef}>
      <button
        type="button"
        className="status-pill"
        onClick={() => {
          setStats(computeStats());
          setOpen((v) => !v);
        }}
        data-testid="privacy-audit-btn"
        title={t.privacyTitle}
      >
        <span className="status-dot emerald" />
        <span className="tabular">{formatBytes(stats.externalBytes)}</span>
      </button>

      {open && (
        <div className="privacy-popover" role="dialog" aria-label={t.privacyTitle}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <strong style={{ fontSize: 12.5 }}>{t.privacyTitle}</strong>
            <span style={{ color: "var(--emerald)", fontSize: 11, fontWeight: 600 }}>{t.localProcessing}</span>
          </div>
          <p style={{ margin: "0 0 12px", fontSize: 11.5, color: "var(--ink-secondary)" }}>{t.privacyDesc}</p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <div className="card-block" style={{ padding: 9, gap: 3 }}>
              <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{t.externalBytes}</span>
              <strong className="tabular" style={{ fontSize: 15, color: "var(--emerald)" }}>
                {formatBytes(stats.externalBytes)}
              </strong>
            </div>
            <div className="card-block" style={{ padding: 9, gap: 3 }}>
              <span style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>{t.externalReqs}</span>
              <strong className="tabular" style={{ fontSize: 15, color: "var(--emerald)" }}>
                {stats.externalRequests}
              </strong>
            </div>
          </div>
          <div style={{ marginTop: 10, fontSize: 11, color: "var(--ink-muted)", display: "flex", justifyContent: "space-between" }}>
            <span>{t.sameOriginAssets}</span>
            <span className="tabular">{stats.sameOriginRequests}</span>
          </div>
        </div>
      )}
    </div>
  );
}
