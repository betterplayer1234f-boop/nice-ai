import { useEffect } from "react";
import { Check, Ban, ShieldCheck, Monitor } from "lucide-react";
import { usePc, answerPc, CATEGORY_LABEL } from "../lib/pc";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";

/** "The AI wants to …" – shown above the input box in Chat and in the Code tab. */
export function PcApproval() {
  const pending = usePc((s) => s.pending);
  const lang = useStore((s) => s.settings.lang);
  const first = pending[0];

  // Alt+Y = allow, Alt+N = deny (same keys as file edits)
  useEffect(() => {
    if (!first) return;
    const h = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      if (e.key.toLowerCase() === "y") (e.preventDefault(), answerPc(first.id, true));
      if (e.key.toLowerCase() === "n") (e.preventDefault(), answerPc(first.id, false));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [first?.id]);

  if (!first) return null;
  const cat = CATEGORY_LABEL[first.category][lang === "de" ? "de" : "en"];
  return (
    <div className="pc-approval">
      <div className="pca-head">
        <Monitor size={15} />
        <b>{t("The AI wants to:")}</b>
        <span>{first.title}</span>
        <span className="tag">{cat}</span>
        {pending.length > 1 && <span className="muted small">+{pending.length - 1}</span>}
      </div>
      {first.detail && <pre className="pca-detail">{first.detail}</pre>}
      <div className="pca-btns">
        <button className="btn small ghost" title={t("Allow this kind of action until NiceAI is closed")} onClick={() => answerPc(first.id, true, true)}>
          <ShieldCheck size={13} /> {t("Always allow")}: {cat}
        </button>
        <span className="grow" />
        <button className="btn small" onClick={() => answerPc(first.id, false)} title="Alt+N">
          <Ban size={13} /> {t("Deny")}
        </button>
        <button className="btn small primary" onClick={() => answerPc(first.id, true)} title="Alt+Y">
          <Check size={13} /> {t("Allow")}
        </button>
      </div>
    </div>
  );
}
