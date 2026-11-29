import { useEffect, useRef, useState } from "react";
import { type Highlight, type RunLog } from "../runLog";
import { type ThreadPair, edgePoint, offLabel, hoverPairs, matrixAngle, rollCallPairs, runIdentity, threadPath } from "../thread";

// The thread (2026-11-30, design brief Stage C): on a laptop, a line from a
// card row to the Spotify search it came from, drawn over the page in one
// fixed SVG. Mounted once in App, so leaving it out is one line there.
//
// - Hover (a card row, or a search in the open "How it was made"): the lit
//   pairs, drawn in 180ms; reduced motion: drawn at once.
// - Roll call: once per new mixtape (not a refine), as its card lands, each song to its search in
//   card order, one at a time (all at once was a comb of lines in the
//   gutter nobody could follow) — only when "How it was made" is open (the
//   searches must be on screen) and never with reduced motion. A hover ends
//   it.
// - Geometry is measured live from the rows and searches every frame while
//   anything is drawn (scroll, resize, the card landing all move them), the
//   card's tilt included; nothing runs while nothing is drawn.
// - A search that is not on the page (closed section, a folded "more", a
//   phone) draws nothing: the paper highlight and the chips carry the link.
//
// aria-hidden and pointer-events: none — it adds nothing a screen reader
// or a click needs; the row's origin line says the same in words.

const DESK = "(min-width: 1120px)";
const REDUCED = "(prefers-reduced-motion: reduce)";
const STEP = 420; // ms each roll call line is up, the next replacing it
const LAND = 600; // ms after the record's sheet is alone on the page (the live one gone)

interface Props {
  log: RunLog | null; // the run on screen: the live one on the wait, the shown take beside the card
  highlight: Highlight;
  hoodOpen: boolean;
}

interface Drawn {
  k: string;
  d: string;
  fade: { x: number; y1: number; y2: number } | null;
  ends: { x: number; y: number }[];
  // a faded end's label: where, and what is off-screen that way
  label: { text: string; x: number; up: boolean; place: "sheet" | "gutter" } | null;
}

const media = (q: string) => typeof window !== "undefined" && window.matchMedia(q).matches;

// the sum of every ancestor's rotation: the card's tilt
function tiltOf(el: Element): number {
  let a = 0;
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    const t = getComputedStyle(n).transform;
    if (t && t !== "none") a += matrixAngle(t);
  }
  return a;
}

function measure(pairs: ThreadPair[]): Drawn[] {
  const out: Drawn[] = [];
  const viewH = window.innerHeight;
  for (const p of pairs) {
    const row = document.querySelector<HTMLElement>(`.card [data-trace-key="${CSS.escape(p.key)}"]`);
    // the record's sheet only: the live one may still be fading out
    const q = document.querySelector<HTMLElement>(`.sheet--record .step-q[data-search-id="${p.id}"]`);
    const sheet = q?.closest(".sheet");
    if (!row || !q || !sheet) continue;
    const rr = row.getBoundingClientRect();
    const qr = q.getBoundingClientRect();
    if (!rr.width || !qr.width) continue;
    const a = edgePoint(rr.left + rr.width / 2, rr.top + rr.height / 2, row.offsetWidth, tiltOf(row), "right");
    const b = edgePoint(qr.left + qr.width / 2, qr.top + qr.height / 2, q.offsetWidth, tiltOf(q), "left");
    // the gutter between the card and the sheet
    const card = row.closest(".card")?.getBoundingClientRect();
    const sx = sheet.getBoundingClientRect().left;
    const mx = card ? (card.right + sx) / 2 : (a.x + b.x) / 2;
    const path = threadPath(a, b, mx, viewH);
    if (!path) continue;
    let label: Drawn["label"] = null;
    if (path.fade) {
      const up = path.fade.y2 === 0;
      const queryOff = b.y < 0 || b.y > viewH;
      label = queryOff
        ? // the search is off-screen: its words, just inside the sheet's edge
          { text: offLabel("query", up, q.querySelector(".step-q-text")?.textContent ?? ""), x: sx + 12, up, place: "sheet" }
        : // the card row is: its number, in the gutter
          { text: offLabel("row", up, row.querySelector(".track-num")?.textContent ?? ""), x: mx, up, place: "gutter" };
    }
    out.push({ k: `${p.key}:${p.id}`, ...path, label });
  }
  return out;
}

export default function Thread({ log, highlight, hoodOpen }: Props) {
  const [roll, setRoll] = useState<{ pairs: ThreadPair[]; at: number } | null>(null);
  const [drawn, setDrawn] = useState<Drawn[]>([]);
  const [now, setNow] = useState(0);
  // the card's ink lives on the card's wrap (App); this sits outside it
  const [ink, setInk] = useState("");
  const sawRunning = useRef(new Set<string>());
  const rolled = useRef(new Set<string>());

  // the roll call: once per run that this page watched run, as it lands
  useEffect(() => {
    if (!log) return;
    const id = runIdentity(log);
    if (log.status === "running") {
      sawRunning.current.add(id);
      rolled.current.delete(id); // "+ New mixtape" with the same prompt is a new run
      return;
    }
    // a new mixtape only: a refine swaps rows under the card as it lands,
    // and its changed rows already say so on the card (not shot as a roll)
    if (log.kind !== "make" || log.status !== "done" || !log.sources || !sawRunning.current.has(id) || rolled.current.has(id)) return;
    rolled.current.add(id); // closed or reduced: no roll call, and not later either
    if (!hoodOpen || media(REDUCED) || !media(DESK)) return;
    const pairs = rollCallPairs(log);
    // `at` is set once the card has landed (the tick below)
    if (pairs.length) setRoll({ pairs, at: Infinity });
  }, [log, hoodOpen]);

  // a hover ends the roll call; so does closing the section. Only a hover
  // that changes once the roll call has started: the pointer resting on the
  // open wait sheet (where the visitor clicked "How it was made") lights a
  // search there, and that highlight gains its songs the instant `done`
  // names them — it cancelled every roll call in a real run before the card
  // had even landed (2026-11-30, diagnosed with r9.mjs livelike: no roll
  // with the mouse left on the sheet, a roll with it moved away).
  const hover = hoodOpen ? hoverPairs(log, highlight) : [];
  const hoverKey = hover.map((p) => `${p.key}:${p.id}`).join(",");
  useEffect(() => {
    if (!hoodOpen) setRoll(null);
  }, [hoodOpen]);
  useEffect(() => {
    if (hoverKey) setRoll((r) => (r && r.at !== Infinity ? null : r));
  }, [hoverKey]);

  // what is drawn now, measured every frame while anything is
  // a roll call running wins over a stale highlight; a new hover ends it (above)
  const rollLive = roll && roll.at !== Infinity;
  const want: ThreadPair[] = rollLive ? roll.pairs : hover.length ? hover : roll ? roll.pairs : [];
  // the roll call's one line now (-1 before it starts)
  const rollAt = roll ? Math.floor((now - roll.at) / STEP) : -1;
  const wantKey = want.map((p) => `${p.key}:${p.id}`).join(",");
  useEffect(() => {
    if (!want.length || !media(DESK)) {
      setDrawn([]);
      return;
    }
    let raf = 0;
    const tick = () => {
      setDrawn(measure(want));
      const wrap = document.querySelector(".card-wrap--desk");
      setInk(wrap ? getComputedStyle(wrap).getPropertyValue("--card-ink").trim() : "");
      const t = performance.now();
      setNow(t);
      // the card lands: the wait's sheet fades out and the record's settles
      if (roll && roll.at === Infinity && document.querySelector(".sheet--record") && !document.querySelector(".sheet--live")) {
        // only the songs whose line can be drawn (a folded "more", both ends
        // off-screen): a gap in the roll call reads as a stall
        const shown = roll.pairs.filter((p) => measure([p]).length > 0);
        setRoll(shown.length ? { pairs: shown, at: t + LAND } : null);
        return;
      }
      if (roll && t > roll.at + roll.pairs.length * STEP) {
        setRoll(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey, roll]);

  if (!drawn.length) return null;
  const reduced = media(REDUCED);
  const rolling = rollLive ? roll : null;
  const shown = drawn.filter((l) => !rolling || rolling.pairs.findIndex((p) => `${p.key}:${p.id}` === l.k) === rollAt);
  return (
    <>
    {/* a faded end's label (panel round 5): which way, and which search */}
    {shown.map((l) =>
      l.label ? (
        <span
          key={`label-${l.k}`}
          className={"thread-label thread-label--" + l.label.place}
          aria-hidden="true"
          style={{
            ...(l.label.up ? { top: 6 } : { bottom: 6 }),
            left: l.label.x,
            ...(ink ? ({ "--card-ink": ink } as React.CSSProperties) : {}),
          }}
        >
          {l.label.text}
        </span>
      ) : null
    )}
    <svg
      className="thread"
      aria-hidden="true"
      focusable="false"
      style={ink ? ({ "--card-ink": ink } as React.CSSProperties) : undefined}
    >
      <defs>
        {/* an end off-screen: the line fades out over its last px before the
            viewport's edge (white → black is opaque → gone) */}
        {drawn.map((l, i) =>
          l.fade ? (
            <g key={l.k}>
              <linearGradient id={`thread-g-${i}`} gradientUnits="userSpaceOnUse" x1={l.fade.x} y1={l.fade.y1} x2={l.fade.x} y2={l.fade.y2}>
                <stop offset="0" stopColor="#fff" />
                <stop offset="1" stopColor="#000" />
              </linearGradient>
              <mask id={`thread-m-${i}`} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
                <rect x="0" y="0" width="100%" height="100%" fill={`url(#thread-g-${i})`} />
              </mask>
            </g>
          ) : null
        )}
      </defs>
      {drawn.map((l, i) => {
        // the roll call: only its line now, in card order
        if (rolling && rolling.pairs.findIndex((p) => `${p.key}:${p.id}` === l.k) !== rollAt) return null;
        const draw = reduced ? " is-static" : "";
        return (
          <g key={l.k} className={"thread-line" + draw} mask={l.fade ? `url(#thread-m-${i})` : undefined}>
            <path className="thread-halo" d={l.d} pathLength={1} />
            <path className="thread-ink" d={l.d} pathLength={1} />
            {l.ends.map((e, j) => (
              <circle key={j} className="thread-end" cx={e.x} cy={e.y} r={3.5} />
            ))}
          </g>
        );
      })}
    </svg>
    </>
  );
}
