import type { AspectRatio, ProjectSummary } from "../../../src/browser-engine.js";
import { type Locale, MESSAGES } from "../i18n.js";
import type { StudioHealth } from "../lib/studio-api.js";
import { PrivacyAudit } from "./PrivacyAudit.js";

const ASPECT_RATIOS: AspectRatio[] = ["16:9", "9:16", "1:1", "4:3"];

interface TopBarProps {
  locale: Locale;
  onToggleLocale: () => void;
  health: StudioHealth;
  projectId: string;
  projectName: string;
  projects: ProjectSummary[];
  onSelectProject: (id: string) => void;
  onCreateNewProject: () => void;
  aspectRatio: AspectRatio;
  onChangeAspectRatio: (ratio: AspectRatio) => void;
  onOpenCapture: () => void;
  onOpenExport: () => void;
  syncNotice?: string | null;
}

export function TopBar({
  locale,
  onToggleLocale,
  health,
  projectId,
  projectName,
  projects,
  onSelectProject,
  onCreateNewProject,
  aspectRatio,
  onChangeAspectRatio,
  onOpenCapture,
  onOpenExport,
  syncNotice,
}: TopBarProps) {
  const t = MESSAGES[locale];
  const isLocalStudio = health.mode === "local-studio";

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand-mark" title={t.brandSubtitle}>
          <span className="brand-icon" aria-hidden="true">
            SF
          </span>
          <span className="brand-title">ScreenForge</span>
        </div>

        <a className="redaction-link" href={`./redaction-playground.html?lang=${locale}`} target="_blank" rel="noopener"
          aria-label={locale === "zh" ? "遮罩演示与零文本遥测，在新标签页打开" : "Mask demo and zero-text telemetry in a new tab"}>
          {locale === "zh" ? "遮罩演示" : "Mask demo"}
        </a>

        {isLocalStudio && projects.length > 0 ? (
          <div className="hide-mobile" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <select
              className="project-select"
              value={projectId}
              aria-label={t.projectsLibrary}
              onChange={(e) => onSelectProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-sm" onClick={onCreateNewProject}>
              +
            </button>
          </div>
        ) : (
          <span
            className="hide-mobile"
            style={{
              fontSize: 12,
              color: "var(--ink-secondary)",
              maxWidth: 210,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={projectName}
          >
            {projectName}
          </span>
        )}

        <button
          type="button"
          className="btn btn-sm"
          onClick={onOpenCapture}
          data-testid="open-capture-btn"
        >
          <span className="status-dot vermilion" />
          <span className="rec-label-full">{t.recordOrImport}</span>
          <span className="rec-label-short">{locale === "zh" ? "录制" : "Rec"}</span>
        </button>
      </div>

      <div className="topbar-center">
        <div className="seg-group" role="group" aria-label={t.aspectRatio}>
          {ASPECT_RATIOS.map((ratio) => (
            <button
              key={ratio}
              type="button"
              className={`seg-btn tabular${aspectRatio === ratio ? " active" : ""}`}
              onClick={() => onChangeAspectRatio(ratio)}
            >
              {ratio}
            </button>
          ))}
        </div>
      </div>

      <div className="topbar-right">
        <span
          className="status-pill hide-mobile"
          data-testid="studio-mode-badge"
          title={isLocalStudio ? `FFmpeg ${health.ffmpegVersion ?? "ready"}` : "Browser RAM"}
        >
          <span className={`status-dot ${isLocalStudio ? "emerald" : "amber"}`} />
          <span>{syncNotice || (isLocalStudio ? t.localStudio : t.offlineBrowser)}</span>
        </span>

        <PrivacyAudit locale={locale} />

        <button
          type="button"
          className="btn btn-sm"
          onClick={onToggleLocale}
          data-testid="lang-toggle-btn"
        >
          {locale === "en" ? "中文" : "EN"}
        </button>

        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={onOpenExport}
          data-testid="open-export-btn"
        >
          {t.exportBtn}
        </button>
      </div>
    </header>
  );
}
