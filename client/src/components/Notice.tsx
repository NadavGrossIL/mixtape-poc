import { useEffect, useRef, type ReactNode } from "react";
import { bringIntoView } from "../bringIntoView";
import type { NoticeContent, NoticeTone } from "../messages";

export type { NoticeContent, NoticeTone };

// The one message component (2026-11-29, design spec §E.1). It replaced
// ErrorAlert and the three styles a message used to come in — small mono,
// the big serif "booked" cap line, a boxed banner — so every failure, cap,
// stop and outcome reads in one voice: a title that names the cause, a body
// that names the one thing to do, and the owner-only server line under it.
// Tone is carried by words and the left rule, never by colour; a `done`
// notice starts with "✓ " and has no rule.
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
      <p className="notice-title">{title}</p>
      {body && <p className="notice-body">{body}</p>}
      {detail && <p className="notice-detail">server said: {detail}</p>}
      {actions && <div className="notice-actions">{actions}</div>}
      {aside && <p className="notice-aside">{aside}</p>}
    </div>
  );
}
