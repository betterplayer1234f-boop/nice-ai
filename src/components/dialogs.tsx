import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { t } from "../lib/i18n";

interface Req {
  kind: "prompt" | "confirm";
  title: string;
  value?: string;
  danger?: boolean;
  resolve: (v: string | boolean | null) => void;
}

const useDlg = create<{ req: Req | null }>(() => ({ req: null }));

export function askText(title: string, value = ""): Promise<string | null> {
  return new Promise((resolve) => useDlg.setState({ req: { kind: "prompt", title, value, resolve: resolve as Req["resolve"] } }));
}

export function askConfirm(title: string, danger = true): Promise<boolean> {
  return new Promise((resolve) =>
    useDlg.setState({ req: { kind: "confirm", title, danger, resolve: (v) => resolve(!!v) } }),
  );
}

export function DialogHost() {
  const req = useDlg((s) => s.req);
  const [val, setVal] = useState("");
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (req) {
      setVal(req.value ?? "");
      setTimeout(() => inp.current?.select(), 30);
    }
  }, [req]);
  if (!req) return null;
  const close = (v: string | boolean | null) => {
    req.resolve(v);
    useDlg.setState({ req: null });
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close(req.kind === "confirm" ? false : null)}>
      <div className="modal panel small-modal" onKeyDown={(e) => e.key === "Escape" && close(req.kind === "confirm" ? false : null)}>
        <div className="modal-body">
          <p className="dlg-title">{req.title}</p>
          {req.kind === "prompt" && (
            <input
              ref={inp}
              className="input"
              value={val}
              autoFocus
              onChange={(e) => setVal(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && val.trim() && close(val.trim())}
            />
          )}
          <div className="dlg-btns">
            <button className="btn ghost" onClick={() => close(req.kind === "confirm" ? false : null)}>
              {t("Cancel")}
            </button>
            {req.kind === "prompt" ? (
              <button className="btn primary" disabled={!val.trim()} onClick={() => close(val.trim())}>
                OK
              </button>
            ) : (
              <button autoFocus className={`btn ${req.danger ? "danger-btn" : "primary"}`} onClick={() => close(true)}>
                {t("Confirm")}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
