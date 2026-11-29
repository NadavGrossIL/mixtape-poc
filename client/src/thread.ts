// The thread (2026-11-30, design brief Stage C): the pure half of the line
// drawn on a laptop from a card row to the Spotify search it came from.
// Thread.tsx measures the page and draws; this file decides which pairs to
// draw and the path's shape, so both are unit-tested without a DOM.
//
// It is an addition, never the signal: the paper highlight and the filled
// number chips (Stage B) carry the link on their own; the thread only makes
// it easier to see at a glance.

import type { Highlight, RunLog } from "./runLog.ts";

export interface ThreadPair {
  key: string; // the card row's trackId
  id: number; // the search's id in this run
}
export interface Pt {
  x: number;
  y: number;
}

const isIndex = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

// the positions this run wrote: a refine claims only its changed rows
function wrote(log: RunLog, index: number): boolean {
  return log.kind === "make" || log.changed.includes(index) || log.writes.some((w) => w.index === index);
}

// every (song, search) link the run's sources state, in card order, each
// song's searches in id order. A song picked without a search has none —
// so no line; its row's origin line says so in words.
function links(log: RunLog | null): { index: number; key: string; ids: number[] }[] {
  if (!log || !Array.isArray(log.sources)) return [];
  const out: { index: number; key: string; ids: number[] }[] = [];
  for (const s of log.sources) {
    if (s.source !== "search" || !isIndex(s.index) || !Array.isArray(s.from) || !wrote(log, s.index)) continue;
    const key = log.trackKeys[s.index];
    const ids = s.from.filter(isIndex).sort((a, b) => a - b);
    if (key && ids.length) out.push({ index: s.index, key, ids });
  }
  return out.sort((a, b) => a.index - b.index);
}

// what a hover draws: a card row → each search it came from; a search →
// each song it led to. Another take's search draws nothing.
export function hoverPairs(log: RunLog | null, h: Highlight): ThreadPair[] {
  if (!log || !h) return [];
  const all = links(log);
  if (h.kind === "track") {
    const l = all.find((x) => x.key === h.key);
    return l ? l.ids.map((id) => ({ key: l.key, id })) : [];
  }
  if (h.take !== log.take) return [];
  return all.filter((x) => x.ids.includes(h.id)).map((x) => ({ key: x.key, id: h.id }));
}

// the roll call as the card lands: one line per song, to its first search,
// in card order
export function rollCallPairs(log: RunLog | null): ThreadPair[] {
  return links(log).map((l) => ({ key: l.key, id: l.ids[0]! }));
}

// a run's identity across the live log and the record's copy of it
export const runIdentity = (log: RunLog) => `${log.kind}|${log.take}|${log.ask}`;

// The midpoint of an element's left or right edge on screen, tilt included.
// `cx, cy` is its bounding box's centre — for a rotated rectangle that is
// still its true centre — `w, h` its untransformed size, `angle` the sum of
// its ancestors' rotations in radians (the card's -0.4deg).
export function edgePoint(cx: number, cy: number, w: number, angle: number, side: "left" | "right"): Pt {
  const s = side === "right" ? 1 : -1;
  return { x: cx + s * (w / 2) * Math.cos(angle), y: cy + s * (w / 2) * Math.sin(angle) };
}

// The rotation in radians a CSS `matrix(a, b, c, d, e, f)` applies; 0 for
// none or anything unreadable.
export function matrixAngle(transform: string): number {
  const m = /^matrix\(([^)]+)\)$/.exec(transform.trim());
  if (!m) return 0;
  const [a, b] = (m[1] ?? "").split(",").map((x) => Number(x));
  return a !== undefined && b !== undefined && Number.isFinite(a) && Number.isFinite(b) ? Math.atan2(b, a) : 0;
}

export interface ThreadPath {
  d: string;
  // an end off-screen: the line runs to the viewport's edge at `x` and fades
  // over the last FADE px, from y1 (opaque) to y2 (the edge, transparent)
  fade: { x: number; y1: number; y2: number } | null;
  ends: Pt[]; // the on-screen ends, where a dot goes
}
export const FADE = 32;
const R = 6; // corner radius

// The path from a card row's right edge `a` to a search's left edge `b`:
// across to the gutter at `mx`, down (or up) it, across to the search — the
// gutter holds the long run, so the line never crosses either paper's text.
// One end off-screen (above 0 or below `viewH`): the line goes to that edge
// of the viewport and fades, never to a guessed place. Both off: null.
export function threadPath(a: Pt, b: Pt, mx: number, viewH: number): ThreadPath | null {
  const off = (p: Pt) => p.y < 0 || p.y > viewH;
  if (off(a) && off(b)) return null;
  const f = (n: number) => Math.round(n * 10) / 10;
  const dy = b.y - a.y;
  const sy = Math.sign(dy) || 1;
  const r = Math.min(R, Math.abs(dy) / 2, Math.abs(mx - a.x), Math.abs(b.x - mx));
  if (!off(a) && !off(b)) {
    const d =
      `M${f(a.x)} ${f(a.y)}H${f(mx - r)}Q${f(mx)} ${f(a.y)} ${f(mx)} ${f(a.y + sy * r)}` +
      `V${f(b.y - sy * r)}Q${f(mx)} ${f(b.y)} ${f(mx + r)} ${f(b.y)}H${f(b.x)}`;
    return { d, fade: null, ends: [a, b] };
  }
  // one end off: from the visible end to the gutter, then along it to the edge
  const vis = off(a) ? b : a;
  const gone = off(a) ? a : b;
  const edge = gone.y < 0 ? 0 : viewH;
  const toward = Math.sign(edge - vis.y) || 1;
  const rr = Math.min(R, Math.abs(edge - vis.y) / 2, Math.abs(mx - vis.x));
  const sx = Math.sign(mx - vis.x) || 1;
  const d = `M${f(vis.x)} ${f(vis.y)}H${f(mx - sx * rr)}Q${f(mx)} ${f(vis.y)} ${f(mx)} ${f(vis.y + toward * rr)}V${f(edge)}`;
  const y1 = edge - toward * Math.min(FADE, Math.abs(edge - vis.y));
  return { d, fade: { x: f(mx), y1: f(y1), y2: f(edge) }, ends: [vis] };
}

// The label at a faded end (panel round 5: a line that just vanished
// answered nothing): which way, and what is there. A search names its query
// in quotes, cut at ~18 characters; a card row its number.
export function offLabel(off: "row" | "query", up: boolean, text: string): string {
  const arrow = up ? "↑" : "↓";
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  if (off === "row") return `${arrow} ${t}`;
  const cut = t.length > 18 ? `${t.slice(0, 17).trimEnd()}…` : t;
  return `${arrow} “${cut}”`;
}
