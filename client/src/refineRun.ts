// The refine run's state — the refine box's text, whether a refine is in
// flight, its stage and progress log, its notice, and undo / redo — as one
// reducer, kept
// out of the hook so it is unit-tested under Node
// (server/test/refineRun.test.ts). useRefine dispatches these actions at the
// points its setters used to run; what the visitor is told stays there.

import type { AdjustLogLine, MixCard } from "./types.ts";
import type { NoticeContent } from "./messages.ts";
import type { RunLog } from "./runLog.ts";
import { changedTrackIds, replacedSongs, type ReplacedSong } from "./card.ts";

// the refine stream's stage, as its events report it
export type RefineStage = "adjusting" | "resolving" | null;

// What failed or was stopped, shown under the refine box: one Notice
// (messages.ts runNotice, 2026-11-29), cause and action in one voice.
export type RefineError = NoticeContent;

// How the last refine ended, shown under the box until the next run.
// "changed": which songs are new (card.ts changedTrackIds; empty when only
// the words changed), what each replaced (card.ts replacedSongs), the card
// the run delivered, whether it was typed in the box or a row's replace, its
// take number and the take it was made from. `redone`: it came back by redo.
// "undone": the earlier card is back on screen; the result is kept as
// `redo`, the very object, so redo can put it back (2026-11-29, spec §F).
// A stopped run is a notice (`error`, tone "stopped"), not an outcome.
export type RefineOutcome =
  | {
      kind: "changed";
      ids: string[];
      replaced: ReplacedSong[];
      result: MixCard;
      typed: boolean;
      take: number;
      parentTake: number;
      redone?: boolean;
    }
  | { kind: "undone"; ids: string[]; replaced: ReplacedSong[]; redo: MixCard; take: number; parentTake: number };

export interface RefineState {
  text: string;
  adjusting: boolean;
  stage: RefineStage;
  log: AdjustLogLine[];
  error: RefineError | null;
  outcome: RefineOutcome | null;
  // The card exactly as it was sent to the last refine that went through —
  // the same object, threadId, refs and order untouched — or null. Undo puts
  // it back (one level), and useRefine hands it out as `previous`. Kept
  // across a later failed or stopped run: the card on screen is still that
  // refine's result, so this is still what came before it. Kept across an
  // undo too: redo is offered only while the card on screen is still it.
  previous: MixCard | null;
  // Bumped on every failure, so the notice scrolls into view even when the
  // same line lands twice in a row (a capped visitor tapping replace again);
  // Notice's focusKey. A replace is tapped up in the track list, and the
  // alert sits under the whole card — on a phone, off-screen. Never reset.
  errorTick: number;
}

export type RefineAction =
  | { type: "textChanged"; text: string }
  | { type: "started" }
  | { type: "stage"; stage: RefineStage }
  | { type: "change"; line: AdjustLogLine }
  | { type: "resolved"; index: number; resolved: boolean }
  | { type: "succeeded"; before: MixCard; after: MixCard; typed: boolean; take: number; parentTake: number }
  | { type: "undone" }
  | { type: "redone" }
  | { type: "left" }
  | { type: "failed"; error: RefineError }
  | { type: "finished" }
  | { type: "reset" };

export const refineIdle: RefineState = {
  text: "",
  adjusting: false,
  stage: null,
  log: [],
  error: null,
  outcome: null,
  previous: null,
  errorTick: 0,
};

// Whether the undo button is offered (2026-11-29), one level: after a typed
// refine went through, while the card on screen is still the very object it
// delivered. A drag, a row's replace or anything else that edits the card
// makes a new object, and from then on putting the earlier card back would
// silently throw that edit away, so the button goes. So does the next
// refine's start, whatever its end (`started` clears the outcome): a failed,
// capped or stopped run leaves the card as it was, but one undo button per
// refine is the rule a visitor can predict. A replace is not undone either:
// its row's own ↻ is the way to change that song again.
//
// Undo calls nothing: the server keeps the last few trusted versions of a
// card (server/trustedCards.ts), and save and share send the card on screen
// so it can pick the one the browser holds. The refine stays counted.
export function canUndo(state: RefineState, card: MixCard | null): boolean {
  const o = state.outcome;
  return (
    !state.adjusting &&
    state.previous !== null &&
    o?.kind === "changed" &&
    o.typed &&
    card !== null &&
    card === o.result
  );
}

// Redo, one level (2026-11-29): after an undo, while the card on screen is
// still exactly the object it went back to. It puts the refine's own result
// back — the very object, threadId and refs intact, which is what the
// server's trusted versions hold. Any edit (a drag, a replace, a new refine)
// makes a new card or a new run, and the offer goes.
export function canRedo(state: RefineState, card: MixCard | null): boolean {
  const o = state.outcome;
  return !state.adjusting && o?.kind === "undone" && card !== null && card === state.previous;
}

// What each row of the card is being replaced with, while a refine runs: the
// song its `change` line names, or null. The refine log listed the incoming
// songs while the card still showed the old ones unmarked, so the screen told
// two stories at once (2026-11-29 design panel); this lets each row say it.
// Positions, not identities: a change line's index is a place on the card
// that was sent, and drag is off while a refine is in flight, so the places
// hold. The last line for a place wins. A line naming the song already there
// (cardDiff.ts reports a rewritten note as a change) replaces nothing, so it
// marks nothing.
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function incomingSongs(
  log: AdjustLogLine[],
  tracks: { artist: string; title: string }[]
): (AdjustLogLine | null)[] {
  return tracks.map((t, i) => {
    const line = log.findLast((l) => l.index === i);
    if (!line || (same(line.artist, t.artist) && same(line.title, t.title))) return null;
    return line;
  });
}

export function refineRun(state: RefineState, action: RefineAction): RefineState {
  switch (action.type) {
    case "textChanged":
      return { ...state, text: action.text };
    // the run's start; the text stays, so a failed refine can be retried
    case "started":
      return { ...state, adjusting: true, error: null, stage: null, log: [], outcome: null };
    case "stage":
      // the same value twice is no change, as a useState setter would see it
      return state.stage === action.stage ? state : { ...state, stage: action.stage };
    case "change":
      return { ...state, log: [...state.log, action.line] };
    case "resolved":
      return {
        ...state,
        log: state.log.map((l) =>
          l.index === action.index ? { ...l, resolved: action.resolved } : l
        ),
      };
    // The merged card is App's; here the run's result is kept, so the card can
    // say what changed. A row's replace leaves the note being typed alone.
    case "succeeded":
      return {
        ...state,
        text: action.typed ? "" : state.text,
        previous: action.before,
        outcome: {
          kind: "changed",
          ids: changedTrackIds(action.before, action.after),
          replaced: replacedSongs(action.before, action.after),
          result: action.after,
          typed: action.typed,
          take: action.take,
          parentTake: action.parentTake,
        },
      };
    // the earlier card is App's again (useRefine hands it back); one level.
    // The result is kept for redo, and `previous` with it: redo is offered
    // while the card on screen is still that object.
    case "undone": {
      const o = state.outcome;
      if (o?.kind !== "changed") return state;
      return {
        ...state,
        outcome: { kind: "undone", ids: o.ids, replaced: o.replaced, redo: o.result, take: o.take, parentTake: o.parentTake },
      };
    }
    // the refine's result is App's again: the outcome is the take's, as it was
    case "redone": {
      const o = state.outcome;
      if (o?.kind !== "undone") return state;
      return {
        ...state,
        outcome: {
          kind: "changed",
          ids: o.ids,
          replaced: o.replaced,
          result: o.redo,
          typed: true,
          take: o.take,
          parentTake: o.parentTake,
          redone: true,
        },
      };
    }
    // the visitor put another take's card on screen with its tab's "Use take
    // N" (2026-11-30): the last refine's outcome, its "new" marks and its
    // undo/redo belong to a card no longer shown, so they go. The take tabs
    // are the way back from here (canUseTake).
    case "left":
      return { ...state, outcome: null, previous: null };
    case "failed":
      return { ...state, error: action.error, errorTick: state.errorTick + 1 };
    // the run's `finally`: the log goes, the error stays on screen
    case "finished":
      return { ...state, adjusting: false, stage: null, log: [] };
    // A new run or "make another one": the old card's error and unsent
    // text go. Only ever dispatched while no refine is in flight, so the
    // rest is idle already.
    case "reset":
      return { ...state, text: "", error: null, outcome: null, previous: null };
  }
}

// ── takes (2026-11-29, design spec §A.2, §F) ──
//
// Every run that put a card on screen is a take: take 1 the generate run,
// then each refine or replace that went through. App keeps their run logs
// beside the card (never on it: runLog.ts says why) for the record panel's
// tabs, the card's "refined: …" line and its TAKE stamp. History is runs,
// not a stack: an undo marks its take undone and the card goes back to the
// take it was made from; a refine after that is the next number, made from
// the undone-to take. A stopped or failed refine changed nothing and is not
// a take. At most MAX_TAKES are kept (runLog's ~40 events each): see
// trimTakes for which.

export const MAX_TAKES = 5;

// Which runs survive the cap (2026-11-29, panel round 3 R2). It used to keep
// the last five, so the sixth take dropped take 1 — the make run — and App's
// take-1 effect, finding no make run, started the takes over: tabs, numbers
// and undo gone. Always kept: the make run, the take on the card, and the
// newest take (so the next number never repeats one already shown). The rest
// is filled newest first, takes still in play before undone ones. Order is
// the runs' own.
export function trimTakes(runs: RunLog[], current: number, undone: readonly number[], max = MAX_TAKES): RunLog[] {
  if (runs.length <= max) return runs;
  const newest = Math.max(...runs.map((r) => r.take));
  const keep = new Set(runs.filter((r) => r.kind === "make" || r.take === current || r.take === newest).map((r) => r.take));
  const rest = [...runs].reverse().filter((r) => !keep.has(r.take));
  for (const r of [...rest.filter((r) => !undone.includes(r.take)), ...rest.filter((r) => undone.includes(r.take))]) {
    if (keep.size >= max) break;
    keep.add(r.take);
  }
  return runs.filter((r) => keep.has(r.take));
}

// ── using an earlier take (2026-11-30) ──
//
// Each take's card is kept beside its run (`cards`), so a take's tab can
// offer "Use take N": that card goes back on screen, the very object, and
// the dot moves to its tab. No route, nothing counted. It works both ways
// (take 1 → "Use take 3"), so nothing is lost and no take is marked undone
// by it; the one-level undo/redo link right after a refine stays as it was,
// the fast path, and using a take clears it (refineRun "left").
//
// The server must still know the card, or Save gets no share page and the
// next refine builds its trusted copy from the wrong parent. It keeps the
// last VERSIONS_PER_CARD versions per title + vibe (server/trustedCards.ts):
// each refine adds its result and moves the version it was made from just
// behind it. `trust` replays exactly that here, twice, and a take is offered
// only when both say the server still holds it: `byKey` per title + vibe
// (the server's key, before its sanitising — a title that differs only in
// spaces or quotes is the one gap), and `any` as if every take shared one
// key, which over-counts a refine that changed the title (so it hides more,
// never less) and covers that gap. Takes are numbers here; the server's
// "same version" de-duplication is not replayed, which only hides more.
export const SERVER_VERSIONS = 3; // server/trustedCards.ts VERSIONS_PER_CARD

export interface Trust {
  byKey: Record<string, number[]>; // oldest first, as the server keeps them
  any: number[];
}

export const trustIdle: Trust = { byKey: {}, any: [] };

export function cardKey(c: { title: string; vibe: string }): string {
  const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
  return `${tidy(c.title)}\n${tidy(c.vibe)}`;
}

// trustedCards.ts add(): drop the version, move the parent up behind it, keep the last few
function pushVersion(list: readonly number[], take: number, parent: number | undefined): number[] {
  const up = parent !== undefined && parent !== take && list.includes(parent) ? [parent] : [];
  return [...list.filter((x) => x !== take && !up.includes(x)), ...up, take].slice(-SERVER_VERSIONS);
}

// What the server keeps after the make run put `card` (take 1) under its key.
export function trustMade(t: Trust, take: number, card: MixCard): Trust {
  const key = cardKey(card);
  return {
    byKey: { ...t.byKey, [key]: pushVersion(t.byKey[key] ?? [], take, undefined) },
    any: pushVersion(t.any, take, undefined),
  };
}

// What the server keeps after a refine sent `before` (take `parent`) and
// wrote `after` (take `take`). Its parent is the version matching the card
// sent, else the newest under that key (trustedCards.ts parentFor); with no
// version at all it stores nothing for the result.
export function trustRefined(t: Trust, take: number, parent: number, before: MixCard, after: MixCard): Trust {
  const from = t.byKey[cardKey(before)] ?? [];
  const serverParent = from.includes(parent) ? parent : from.at(-1);
  const key = cardKey(after);
  const sameKey = key === cardKey(before);
  return {
    byKey:
      serverParent === undefined
        ? t.byKey
        : { ...t.byKey, [key]: pushVersion(t.byKey[key] ?? [], take, sameKey ? serverParent : undefined) },
    any: pushVersion(t.any, take, serverParent),
  };
}

export interface Takes {
  runs: RunLog[]; // oldest first
  current: number; // the take on the card now
  undone: number[];
  parents: Record<number, number>; // take → the take it was made from
  // take → its refine note. Kept when the run is trimmed: the card still says
  // how it was refined.
  notes: Record<number, string>;
  // each kept take's card, as it was last on screen (a drag included)
  cards: Record<number, MixCard>;
  trust: Trust;
}

export const takesIdle: Takes = { runs: [], current: 1, undone: [], parents: {}, notes: {}, cards: {}, trust: trustIdle };

export type TakesAction =
  // the generate run that made take 1, as it is now (it can still gain
  // its keys after the card arrived), and the card it made
  | { type: "make"; run: RunLog; card?: MixCard }
  // `before`: the card the refine was sent (the parent take's, as on
  // screen); `after`: the card it delivered
  | { type: "refined"; run: RunLog; parent: number; before?: MixCard; after?: MixCard }
  | { type: "undone"; take: number; backTo: number }
  | { type: "redone"; take: number }
  // "Use take N": `leaving` is the card on screen now, kept as the current
  // take's so a drag on it is not lost
  | { type: "used"; take: number; leaving: MixCard }
  | { type: "reset" };

export function nextTake(t: Takes): number {
  return Math.max(t.current, 0, ...t.runs.map((r) => r.take)) + 1;
}

// The refine notes behind the card on screen, oldest first: from its take back
// to take 1. An undone take is off this chain, because the next take is made
// from the one the undo went back to.
export function notesBehind(t: Takes): string[] {
  const notes: string[] = [];
  const seen = new Set<number>(); // a stored chain can be edited into a loop
  for (let take: number | undefined = t.current; take !== undefined && !seen.has(take); take = t.parents[take]) {
    seen.add(take);
    const note = t.notes[take];
    if (note) notes.unshift(note);
  }
  return notes;
}

// Whether a take's tab offers "Use take N": not the take on the card, still
// kept (trimTakes; a trimmed take has no card), and still held by the server
// (Trust above). App adds the moment: no run in flight, no save, not saved.
export function canUseTake(t: Takes, take: number): boolean {
  const card = t.cards[take];
  return (
    take !== t.current &&
    card !== undefined &&
    t.runs.some((r) => r.take === take) &&
    t.trust.any.includes(take) &&
    (t.trust.byKey[cardKey(card)]?.includes(take) ?? false)
  );
}

const cardsOf = (cards: Record<number, MixCard>, runs: RunLog[]) =>
  Object.fromEntries(runs.filter((r) => cards[r.take]).map((r) => [r.take, cards[r.take]!])) as Record<number, MixCard>;

export function takesRun(t: Takes, a: TakesAction): Takes {
  switch (a.type) {
    case "make": {
      const had = t.runs.find((r) => r.kind === "make");
      if (had === a.run) return t;
      if (had) return { ...t, runs: t.runs.map((r) => (r === had ? a.run : r)) };
      const card = a.card ?? t.cards[a.run.take];
      const cards = card ? { ...t.cards, [a.run.take]: card } : t.cards;
      const trust = a.card && !t.trust.any.includes(a.run.take) ? trustMade(t.trust, a.run.take, a.card) : t.trust;
      // a make run arriving after refines (its end landed late): it goes
      // first, and the takes already made stay as they are
      if (t.runs.length) return { ...t, runs: [a.run, ...t.runs], cards, trust };
      return { ...takesIdle, runs: [a.run], current: a.run.take, cards, trust };
    }
    case "refined": {
      const all = [...t.runs.filter((r) => r.take !== a.run.take), a.run];
      const runs = trimTakes(all, a.run.take, t.undone);
      const cards = { ...t.cards };
      if (a.before) cards[a.parent] = a.before;
      if (a.after) cards[a.run.take] = a.after;
      return {
        runs,
        current: a.run.take,
        undone: t.undone,
        parents: { ...t.parents, [a.run.take]: a.parent },
        notes: a.run.kind === "refine" ? { ...t.notes, [a.run.take]: a.run.ask } : t.notes,
        cards: cardsOf(cards, runs),
        trust: a.before && a.after ? trustRefined(t.trust, a.run.take, a.parent, a.before, a.after) : t.trust,
      };
    }
    case "undone":
      return { ...t, current: a.backTo, undone: t.undone.includes(a.take) ? t.undone : [...t.undone, a.take] };
    case "redone":
      return { ...t, current: a.take, undone: t.undone.filter((x) => x !== a.take) };
    case "used":
      if (!t.cards[a.take] || a.take === t.current) return t;
      return {
        ...t,
        cards: { ...t.cards, [t.current]: a.leaving },
        current: a.take,
        undone: t.undone.filter((x) => x !== a.take),
      };
    case "reset":
      return takesIdle;
  }
}
