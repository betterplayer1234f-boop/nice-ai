import { useState } from "react";
import { ArrowUpCircle, ExternalLink, Loader2, RotateCw, X } from "lucide-react";
import { renderMarkdown } from "../lib/markdown";
import { t } from "../lib/i18n";
import { installUpdate, restartApp, useUpdate } from "../lib/update";
import { fmtBytes } from "../lib/api";
import { api } from "../lib/api";

/** Floating card when a new NiceAI version is on GitHub: what's new, update, restart. */
export function UpdateBanner() {
  const { info, phase, received, total, error, dismissed } = useUpdate();
  const [notes, setNotes] = useState(false);
  if (!info?.available || dismissed === info.latest) return null;
  const busy = phase === "download" || phase === "install";
  const pct = total ? Math.round((received / total) * 100) : 0;
  return (
    <div className="update-card panel" role="status">
      <div className="uc-head">
        <ArrowUpCircle size={17} className="uc-icon" />
        <div className="uc-title">
          <b>{phase === "ready" ? t("Update installed") : `NiceAI ${info.latest}`}</b>
          <span className="muted small">
            {phase === "ready"
              ? t("Restart NiceAI to use the new version.")
              : phase === "download"
                ? `${t("Downloading")}… ${total ? `${pct}% · ${fmtBytes(received)} / ${fmtBytes(total)}` : fmtBytes(received)}`
                : phase === "install"
                  ? t("Installing… (your system may ask for your password)")
                  : `${t("A new version is available")} · ${t("you have")} ${info.current}`}
          </span>
        </div>
        {!busy && phase !== "ready" && (
          <button className="icon-btn tiny" title={t("Later")} onClick={() => useUpdate.setState({ dismissed: info.latest })}>
            <X size={13} />
          </button>
        )}
      </div>
      {busy && (
        <div className="uc-bar">
          <span style={{ width: phase === "install" ? "100%" : `${pct}%` }} className={phase === "install" || !total ? "indeterminate" : ""} />
        </div>
      )}
      {notes && info.notes && <div className="uc-notes md" dangerouslySetInnerHTML={{ __html: renderMarkdown(info.notes) }} />}
      {phase === "error" && error && <div className="msg-error small">{error}</div>}
      <div className="uc-btns">
        {info.notes && (
          <button className="btn small ghost" onClick={() => setNotes(!notes)}>
            {notes ? t("Hide changes") : t("What's new")}
          </button>
        )}
        <button className="btn small ghost" title={info.page} onClick={() => api.openPath(info.page).catch(() => {})}>
          <ExternalLink size={12} /> GitHub
        </button>
        <span className="grow" />
        {phase === "ready" ? (
          <button className="btn small primary" onClick={() => restartApp()}>
            <RotateCw size={12} /> {t("Restart now")}
          </button>
        ) : info.method === "manual" ? (
          <button className="btn small primary" onClick={() => api.openPath(info.page).catch(() => {})}>
            {t("Download")}
          </button>
        ) : (
          <button className="btn small primary" disabled={busy} onClick={() => installUpdate()}>
            {busy ? <Loader2 size={12} className="spin" /> : <ArrowUpCircle size={12} />} {t("Update now")}
          </button>
        )}
      </div>
    </div>
  );
}
