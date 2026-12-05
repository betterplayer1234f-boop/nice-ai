import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { t } from "../lib/i18n";
import { renderMarkdown } from "../lib/markdown";
import { Chaser } from "./ui";

/**
 * Shows the model's reasoning.
 * - While thinking: stays open and shows ALL text. It follows new text only when you are
 *   already at the bottom, so you can scroll up and read without being pulled away.
 * - When done: folds up to one line ("Thought for 12 s"). Click to reopen.
 */
export function ThinkBox({ text, live, ms }: { text: string; live: boolean; ms?: number }) {
  const [open, setOpen] = useState(live);
  const [pinned, setPinned] = useState(false);
  const [follow, setFollow] = useState(true);
  const [elapsed, setElapsed] = useState(0);
  const start = useRef(Date.now());
  const body = useRef<HTMLDivElement>(null);

  // live timer
  useEffect(() => {
    if (!live) return;
    start.current = Date.now() - elapsed * 1000;
    const i = setInterval(() => setElapsed(Math.round((Date.now() - start.current) / 1000)), 1000);
    return () => clearInterval(i);
  }, [live]);

  // open while thinking, fold when finished (unless the user opened it on purpose)
  useEffect(() => {
    if (live) setOpen(true);
    else if (!pinned) setOpen(false);
  }, [live]);

  // follow new text only if the user is at the bottom
  useEffect(() => {
    const el = body.current;
    if (el && live && follow) el.scrollTop = el.scrollHeight;
  }, [text, live, follow]);

  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const secs = ms ? (ms / 1000).toFixed(1) : elapsed ? String(elapsed) : "";

  return (
    <div className={`thinkbox ${live ? "live" : ""} ${open ? "open" : ""}`}>
      <button
        className="tb-head"
        onClick={() => {
          setOpen(!open);
          setPinned(!open);
        }}
      >
        {live ? <Chaser /> : <ChevronRight size={13} className={`chev ${open ? "open" : ""}`} />}
        <span className={live ? "act-label" : ""}>{live ? t("Thinking…") : `${t("Thought for")} ${secs}s`}</span>
        <span className="tb-count">
          {live ? `${elapsed}s · ` : ""}
          {words} {t("words")}
        </span>
        {live && !follow && open && (
          <span
            className="tb-follow small"
            onClick={(e) => {
              e.stopPropagation();
              setFollow(true);
            }}
          >
            ↓ {t("Follow")}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={body}
          className="tb-body"
          onScroll={() => {
            const el = body.current!;
            const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            if (atBottom !== follow) setFollow(atBottom);
          }}
        >
          {live ? <div className="tb-plain">{text}</div> : <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />}
        </div>
      )}
    </div>
  );
}
