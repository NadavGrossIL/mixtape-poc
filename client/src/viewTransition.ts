import { flushSync } from "react-dom";

// Home → wait as one move (2026-11-29, design spec §D.2). A design panel
// found the laptop's run start a jump: home is a centred column, the wait two
// columns, and the prompt box vanished. With the View Transitions API the box
// the visitor typed into visibly becomes the sleeve being filled in (one
// shared name, `mt-sleeve`: the composer on home, the sleeve on the wait),
// the wordmark settles into its compact size and the run panel rises in
// beside it. Wait → card ("land") stays the in-place swap it was; only the
// panel moves down to make room under Save and Refine.
//
// An enhancement over a complete CSS path: without the API, on a phone, under
// reduced motion, for a jam run (no sleeve) or a retry from the halted screen
// (already two columns) it runs `update()` directly and the existing entry
// fades make the switch a settle, not a blink. The skip rule lives here, not
// in the callers. `data-vt` on <html> scopes the CSS for each kind of move
// for as long as it runs.

type Doc = Document & {
  startViewTransition?: (cb: () => void) => { finished: Promise<void>; updateCallbackDone: Promise<void> };
};

// Resolves once `update()` has run. With the API that is a frame or two
// later (the old snapshot is taken first), so a caller must await it before
// dispatching anything that follows the update: a refused run (a 429 cap
// answers in ~50ms) otherwise ended before it had started, and the started
// action then landed last, leaving the wait screen up with no run behind it
// (found 2026-11-29, by the cap replay).

export function withViewTransition(
  kind: "start" | "land",
  update: () => void,
  opts: { sleeve: boolean; from: "home" | "halted" | "wait" }
): Promise<void> {
  const doc = typeof document === "undefined" ? null : (document as Doc);
  const ok =
    !!doc?.startViewTransition &&
    window.matchMedia("(min-width: 1120px)").matches &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
    opts.sleeve &&
    ((kind === "start" && opts.from === "home") || (kind === "land" && opts.from === "wait"));
  if (!ok || !doc?.startViewTransition) {
    update();
    return Promise.resolve();
  }
  const root = document.documentElement;
  root.dataset.vt = kind;
  try {
    const t = doc.startViewTransition(() => flushSync(update));
    t.finished.finally(() => {
      if (root.dataset.vt === kind) delete root.dataset.vt;
    });
    // a skipped or failed transition still runs the update, or rejects
    // before it: either way the caller may go on
    return t.updateCallbackDone.catch(() => {});
  } catch {
    delete root.dataset.vt;
    update();
    return Promise.resolve();
  }
}
