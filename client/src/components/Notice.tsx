import { useEffect, useRef, type ReactNode } from "react";
import { bringIntoView } from "../bringIntoView";
import type { NoticeContent, NoticeTone } from "../messages";

export type { NoticeContent, NoticeTone };

// The one message component (2026-11-29, design spec §E.1). It replaced
// ErrorAlert and the three styles a message used to come in — small mono,
// the big serif "booked" cap line, a boxed banner — so every failure, cap,
// stop and outcome reads in one voice: a title that names the cause, a body
// that names the one thing to do, and the owner-only server line under it.
//
// One box for every tone (2026-11-29, panel round 3 L2): a success, a note,
// a failure, a cap and a stop differ only by the mark in the icon column —
// ✓ i ! – ■ — never by type, size, spacing or where the mark sits. The
// round before, a success had a bold ✓ line with no rule, failures a left
// rule, and the saved and idle lines were plain text: three styles. The
// mark is decoration (aria-hidden); the words carry the tone.
//
// No live role: the hook that sets a notice announces it once through App's
// single polite live region. A role="alert" here as well read every
// failure twice.
//
// `focusKey`: errors, limits and stops scroll into view and take focus when
// the key changes to a non-zero value, so eye and screen reader land on the
// message — the button that started the run just changed back under the
// pointer. The effect runs after the commit that mounts the element, either
// because it was just mounted (each run start clears its notice) or because
// it was already up and the key changed. A `done` notice passes a key only
// when the control the pointer was on vanished with it (Undo → Redo).

export interface NoticeProps extends NoticeContent {
  actions?: ReactNode;
  aside?: string;
  focusKey?: number;
  className?: string;
}

const MARK: Record<NoticeTone, string> = {
  done: "✓",
  info: "i",
  error: "!",
  limit: "–",
  stopped: "■",
};

export default function Notice({ tone, title, body, detail, actions, aside, focusKey, className }: NoticeProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!focusKey || !el) return;
    bringIntoView(el);
  }, [focusKey]);

  return (
    <div
      className={"notice notice--" + tone + (className ? " " + className : "")}
      tabIndex={focusKey !== undefined ? -1 : undefined}
      ref={ref}
    >
      <span className="notice-mark" aria-hidden>
        {MARK[tone]}
      </span>
      <div className="notice-text">
        {/* an empty title is no title: an undo's outcome is its link
            alone (RefinePanel, panel round 6) */}
        {title && <p className="notice-title">{title}</p>}
        {body && <p className="notice-body">{body}</p>}
        {detail && <p className="notice-detail">server said: {detail}</p>}
        {actions && <div className="notice-actions">{actions}</div>}
        {aside && <p className="notice-aside">{aside}</p>}
      </div>
    </div>
  );
}
