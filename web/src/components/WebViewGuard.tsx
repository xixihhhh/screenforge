import { useEffect, useState } from "react";
import { type Locale, MESSAGES } from "../i18n.js";

export function detectInAppWebView(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("webview") === "1") return true;
    const ua = navigator.userAgent || "";
    return /MicroMessenger|XiaoHongShu|xhs|Weibo|QQ\/|BytedanceWebview|DingTalk/i.test(ua);
  } catch {
    return false;
  }
}

export function WebViewGuard({ locale }: { locale: Locale }) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setVisible(detectInAppWebView());
  }, []);

  if (!visible) return null;
  const t = MESSAGES[locale];

  return (
    <div className="webview-banner" role="alert" data-testid="webview-banner">
      <div className="webview-banner-text">
        <span className="status-dot amber" />
        <span>{t.webviewBanner}</span>
      </div>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => setVisible(false)}
      >
        {t.webviewDismiss}
      </button>
    </div>
  );
}
