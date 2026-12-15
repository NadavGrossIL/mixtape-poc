// The run as a list of steps (2026-11-29, the owner on the open "How it was
// made": "really not clear"). The three-lane chart, its legend and the
// separate search table are replaced by one list: one row per thing the
// curator did, in order, each a plain sentence. The sentence is the label,
// so nothing needs a legend. (Its durations and the bars on one time axis
// left the visitor's view on 2026-11-30; `ms` stays for the halt's time.)
//
//   a model call         a thinking row, its words from what it DID: chose
//                        what to look up, chose the songs, or thought it over
//   searches between     one row, "Turned your prompt into N Spotify searches", with every
//   two calls            query nested under it and what each one led to
//   the check            the last row: "Checked every song on Spotify", or
//                        "Checked 8 songs on Spotify — 7 confirmed, 08 not"
//   a halt               "Stopped by you at 11.0s" / "Timed out at 11.0s" /
//                        "Failed at 11.0s" (the cause is the Notice's)
//
// Rows come from real events only; every search is in exactly one row. Pure:
// no React, no DOM, no clock (the caller passes `now`, the run's one clock).
// No hostile input prints "NaN", "undefined", "null" or "Infinity", and no
// row says "call N", "round", "queued", "summed" or "asked":
// server/test/runSteps.test.ts feeds it some.
//
// The visitor sees fewer rows than this makes (2026-11-30, inspector plan
// item 4): visitorSteps() drops the "quiet" thinking rows that carry no
// outcome ("Read your prompt and chose what to look up"), and the list
// shows no times — the owner's /runs page keeps those. runSteps itself stays
// the full record: the refine head (RefinePanel) reads its running row.

import {
  type LoggedCall,
  type LoggedSearch,
  type RunLog,
  callsOf,
  endOf,
  fin,
  mentions,
  songNumber,
  writingCalls,
  yieldsOf,
  namesArtist,
} from "./runLog.ts";

export type StepTone = "think" | "spotify";

export interface StepQuery {
  id: number;
  query: string;
  // what came of it, in words ("already looked up", "not used"), or null
  note: string | null;
  // the card positions (0-based) it led to; empty until the run's end names them
  songs: number[];
  // a song it led to whose artist the query doesn't name: who it is and where
  // it sat in the results, so "Nils Frahm" → song 01 doesn't read as a
  // mistake when song 01 is Ólafur Arnalds (2026-11-29, a live run)
  strangers: { index: number; artist: string; rank: number | null; of: number | null }[];
  pending: boolean; // still waiting on Spotify
  answered: boolean; // Spotify answered (live: before the songs are known)
}

export interface Step {
  key: string; // stable identity: "seed", "think-2", "batch-0", "check", "end"
  n: number | null; // the printed step number; null for the halt row
  tone: StepTone | null; // null: the halt row (no bar)
  sentence: string;
  start: number; // ms on the run's timeline
  ms: number; // how long it took (so far, while running)
  running: boolean;
  queries: StepQuery[];
  writes: number[]; // write indices this step wrote (a card-row hover lights it)
  // what came of it, on its own italic line under the sentence (2026-11-30,
  // panel round 4: never ", already looked up" in the sentence itself)
  note?: string | null;
  // a thinking row with no outcome of its own ("Read the results and chose
  // what else to look up", "Thought it over"): the visitor's list leaves it
  // out unless it is what is happening now (visitorSteps)
  quiet?: boolean;
}

export interface StepList {
  steps: Step[];
  totalMs: number;
  live: boolean;
}

const text = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const quote = (s: string) => `“${s}”`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const nonNeg = (v: unknown, or = 0) => Math.max(0, fin(v) ?? or);
const refused = (s: LoggedSearch) => s.outcome === "budget" || s.outcome === "repeat-cap";
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
// "08", "06 and 08", "03, 06 and 08"
export const andList = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

// A step's duration, in one unit: tenths of a second ("0.5s", "12.1s",
// "1:04.2"). Mono, right-aligned: a column of them lines up. Never "0 ms" or
// "0.0s" (2026-11-29, a live run: a check answered from what was already
// looked up read "· 0 ms"): under a millisecond is no duration at all (""),
// and anything else under a tenth is "0.1s".
export function stepDuration(ms: unknown): string {
  const raw = nonNeg(ms);
  if (raw < 1) return "";
  const v = Math.round(raw);
  const t = Math.max(1, Math.round(v / 100));
  if (t < 600) return `${(t / 10).toFixed(1)}s`;
  const m = Math.floor(t / 600);
  const rest = (t % 600) / 10;
  return `${m}:${rest < 10 ? "0" : ""}${rest.toFixed(1)}`;
}

// the halt row: what happened and when; the cause is the Notice's
export function haltSentence(log: Pick<RunLog, "status" | "cause"> & { kind?: RunLog["kind"] }, at: number): string | null {
  const when = stepDuration(at);
  const at_ = when ? ` at ${when}` : "";
  if (log.status === "stopped") return `Stopped by you${at_}`;
  if (log.status === "failed")
    // no cause here (2026-11-30, blind panel): the Notice above the list
    // already says it, and the same words twice read as two failures
    return log.cause === "deadline" ? `Timed out${at_}` : `Failed${at_}`;
  return null;
}

// what the note asked for, short enough for a row
const noteOf = (log: RunLog) => {
  const a = text(log.ask);
  return a.length > 60 ? `${a.slice(0, 57).trimEnd()}…` : a;
};

// the calls, cleaned: a real n and a start, sorted
function cleanCalls(log: RunLog): LoggedCall[] {
  return arr<LoggedCall>(callsOf(log))
    .filter((c) => c && Number.isInteger(c.n) && fin(c.at) !== null)
    .map((c) => ({ ...c, at: Math.max(0, c.at), doneAt: fin(c.doneAt) }))
    .sort((a, b) => a.n - b.n);
}

// Every search in exactly one batch: after the latest call that had answered
// when it was asked (50ms of slack, as the server stamps them together), or
// in the leading batch (-1) when none had.
function batchOf(calls: LoggedCall[], s: LoggedSearch): number {
  let owner = -1;
  calls.forEach((c, i) => {
    if (c.doneAt !== null && c.doneAt - 50 <= s.at) owner = i;
  });
  return owner;
}

function queryOf(log: RunLog, s: LoggedSearch, running: boolean): StepQuery {
  const q = text(s.query) || "a search with no words";
  const answered = s.doneAt !== null && !refused(s) && s.outcome !== "failed" && s.outcome !== "quota";
  const songs = log.sources && answered ? yieldsOf(log, s.id) : [];
  let note: string | null = null;
  if (refused(s)) note = "not run: search limit reached";
  else if (s.outcome === "failed" || s.outcome === "quota") note = "Spotify didn't answer";
  else if (s.doneAt === null) note = running ? null : "Spotify didn't answer";
  else if (fin(s.count) === 0) note = "0 results";
  // a reused answer is still a search the agent asked for (panel round 4:
  // "already looked up" beside "4 searches" read as one not being a search)
  else if (log.sources && !songs.length) note = "not used";
  const strangers = songs.flatMap((index) => {
    const artist = text(arr<RunLog["writes"][number]>(log.writes).find((w) => w?.index === index)?.artist);
    // "The xx" has no word of 3+ letters for `mentions`; namesArtist reads it
    if (!artist || mentions(artist, q) || namesArtist(artist, q)) return [];
    const hit = arr<{ id: number; rank: number; of: number }>(
      arr<NonNullable<RunLog["sources"]>[number]>(log.sources).find((x) => x?.index === index)?.hits
    ).find((h) => h?.id === s.id);
    const rank = fin(hit?.rank);
    const of = fin(hit?.of);
    return [{ index, artist, rank: rank !== null && rank >= 1 ? rank : null, of: of !== null && of >= 1 ? of : null }];
  });
  return { id: s.id, query: q, note, songs, strangers, pending: running && s.doneAt === null && !s.outcome, answered };
}

// The steps of one run, on its own timeline. `now`: the run's clock
// (liveNow) while it runs; ignored once it has ended.
// `paced`: the run has ended but the wait's sleeve still puts its check marks
// down one at a time, so the check row says what it did without a count the
// sleeve hasn't shown yet.
// `position`: the card number a write index sits at now (StepList's), so an
// unconfirmed song is named where the visitor sees it; songNumber by default.
export function runSteps(
  log: RunLog | null | undefined,
  now?: number,
  opts: { paced?: boolean; position?: (index: number) => string } = {}
): StepList {
  const empty: StepList = { steps: [], totalMs: 0, live: false };
  if (!log || typeof log !== "object") return empty;
  const live = log.status === "running";
  const searches = arr<LoggedSearch>(log.searches)
    .filter((s) => s && Number.isInteger(s.id) && fin(s.at) !== null)
    .map((s) => ({ ...s, at: Math.max(0, s.at), doneAt: fin(s.doneAt) }));
  const writes = arr<RunLog["writes"][number]>(log.writes).filter((w) => w && fin(w.at) !== null);
  const checks = arr<RunLog["checks"][number]>(log.checks).filter((c) => c && fin(c.at) !== null);
  const safe: RunLog = {
    ...log,
    searches,
    writes,
    checks,
    changed: arr<number>(log.changed),
    trackKeys: arr<string>(log.trackKeys),
    marks: log.marks && typeof log.marks === "object" ? log.marks : newMarks(),
    sources: Array.isArray(log.sources) ? log.sources : null,
    totalMs: fin(log.totalMs),
  };
  const end = Math.max(0, live ? endOf(safe, fin(now) ?? 0) : (safe.totalMs ?? endOf(safe)));
  const calls = cleanCalls(safe);
  const writers = writingCalls({ ...safe, calls }, end);
  const steps: Step[] = [];
  const step = (s: Omit<Step, "n" | "ms"> & { endAt: number }) => {
    const { endAt, ...rest } = s;
    steps.push({ ...rest, n: null, start: Math.min(s.start, end), ms: Math.max(0, Math.min(endAt, end) - s.start) });
  };

  // a seed playlist's songs read off Spotify first
  const seedAt = fin(safe.marks.seedAt);
  if (seedAt !== null) {
    const until = fin(safe.marks.curateAt) ?? calls[0]?.at ?? end;
    const reading = live && fin(safe.marks.curateAt) === null && !calls.length;
    step({
      key: "seed",
      tone: "spotify",
      sentence: reading ? "Reading your playlist on Spotify…" : "Read your playlist on Spotify",
      start: seedAt,
      endAt: Math.max(seedAt, until),
      running: reading,
      queries: [],
      writes: [],
    });
  }

  // the searches, batched
  const batches = new Map<number, LoggedSearch[]>();
  for (const s of searches) {
    const b = batchOf(calls, s);
    batches.set(b, [...(batches.get(b) ?? []), s]);
  }
  let searchedYet = false;
  const pushBatch = (b: number) => {
    const list = batches.get(b);
    if (!list?.length) return;
    const ran = list.filter((s) => !refused(s));
    const pendingAny = live && list.some((s) => s.doneAt === null && !s.outcome);
    const start = Math.min(...list.map((s) => s.at));
    const last = Math.max(start, ...list.map((s) => s.doneAt ?? (pendingAny ? end : s.at)));
    // "for 6 things" was vague (owner, 2026-11-30): say what they are —
    // searches the agent wrote from the prompt; the rows under it are them
    const n = plural(ran.length, searchedYet ? "more Spotify search" : "Spotify search", searchedYet ? "more Spotify searches" : "Spotify searches");
    const fromPrompt = !searchedYet && safe.kind === "make";
    let sentence: string;
    if (!ran.length) sentence = "Couldn't search Spotify: search limit reached";
    else if (pendingAny) sentence = fromPrompt ? `Turning your prompt into ${n}…` : `Running ${n}…`;
    else sentence = fromPrompt ? `Turned your prompt into ${n}` : `Ran ${n}`;
    if (ran.length) searchedYet = true;
    step({
      key: `batch-${b < 0 ? 0 : calls[b]!.n}`,
      tone: "spotify",
      sentence,
      start,
      endAt: pendingAny ? end : last,
      running: pendingAny,
      queries: list.map((s) => queryOf(safe, s, live)),
      writes: [],
    });
  };

  pushBatch(-1);
  const kind = safe.kind;
  const lastWriter = [...calls].reverse().find((c) => writers.has(c.n));
  calls.forEach((c, i) => {
    const open = c.doneAt === null;
    const cEnd = open ? end : Math.min(end, c.doneAt!);
    const mine = writes.filter((w) => w.at >= c.at - 1 && w.at <= cEnd + 250).map((w) => w.index);
    const isWriter = writers.has(c.n);
    const isLastWriter = lastWriter?.n === c.n;
    const wrote = isLastWriter && !mine.length ? writes.map((w) => w.index) : mine;
    const asked = (batches.get(i)?.length ?? 0) > 0 || nonNeg(c.searches) > 0;
    const first = i === 0;
    const running = open && live;
    const sentence = thinkSentence({ log: safe, kind, first, open, running, failed: c.failed === true, isWriter, isLastWriter, asked, wrote: wrote.length, hasWrites: mine.length > 0 });
    // a refine's new songs with no search of their own, said on the step
    // that wrote them, in the row's own words (panel round 4)
    let note: string | null = null;
    if (kind !== "make" && isLastWriter && !running && Array.isArray(safe.sources)) {
      const fresh = writes.map((w) => w.index).filter((ix) => safe.changed.includes(ix));
      const bare = fresh.filter((ix) => {
        const src = arr<NonNullable<RunLog["sources"]>[number]>(safe.sources).find((x) => x?.index === ix);
        return src && (src.source === "earlier" || src.source === "no-ref");
      }).length;
      if (bare) note = `Picked ${plural(bare, "song", "songs")} without a new search`;
    }
    // no outcome of its own: it only read and chose what to look up, or
    // thought it over (a failed call's retry and any call that wrote stay)
    const quiet = !isWriter && !mine.length && c.failed !== true && !note;
    step({ key: `think-${c.n}`, tone: "think", sentence, start: c.at, endAt: cEnd, running, queries: [], writes: isWriter ? wrote : [], note, quiet });
    pushBatch(i);
  });

  // an older log with no model calls: its searches are all in batch -1
  // (pushed above); thinking is never invented

  // the check
  if (checks.length || fin(safe.marks.checkAt) !== null) {
    const ats = checks.map((c) => c.at);
    const checkAt = fin(safe.marks.checkAt);
    const start = Math.min(checkAt ?? Infinity, ...ats);
    const startAt = Number.isFinite(start) ? start : end;
    const lastAt = ats.length ? Math.max(startAt, ...ats) : startAt;
    const running = live;
    const n = checks.length;
    const all = kind === "make" && n > 0 && n >= writes.length;
    // no "8 of 8 found" (2026-11-29 deletion pass): the card's legend says
    // how many Spotify found, and the sleeve counts them while it paces
    // the per-song results the card's rows show (a check's `resolved`): a
    // song Spotify couldn't confirm is named here too, by its card number, so
    // the row never says "every song" over a row that says "not on Spotify"
    // (2026-11-30, blind panel). One row per index: the latest check wins.
    const latest = new Map<number, boolean>();
    for (const c of checks) if (Number.isInteger(c.index)) latest.set(c.index, c.resolved === true);
    const at = opts.position ?? songNumber;
    const missed = [...latest].filter(([, ok]) => !ok).map(([ix]) => at(ix)).sort();
    const songWord = kind === "make" ? ["song", "songs"] : ["new song", "new songs"];
    let sentence: string;
    if (running || !n || opts.paced) sentence = running ? "Checking the songs on Spotify…" : "Checked the songs on Spotify";
    else if (missed.length)
      sentence = `Checked ${plural(latest.size, songWord[0]!, songWord[1]!)} on Spotify — ${latest.size - missed.length} confirmed, ${andList(missed)} not`;
    else if (all) sentence = "Checked every song on Spotify";
    // a refine's: "Found", so it never sits as "checked" above the notes
    // line saying the new notes are not checked
    else sentence = `${kind === "make" ? "Checked" : "Found"} ${plural(n, songWord[0]!, songWord[1]!)} on Spotify`;
    step({ key: "check", tone: "spotify", sentence, start: startAt, endAt: running ? end : lastAt, running, queries: [], writes: [] });
  }

  // in the order things began; numbered after
  steps.sort((a, b) => a.start - b.start || order(a.key) - order(b.key));
  let k = 0;
  for (const s of steps) s.n = ++k;

  const halt = haltSentence(safe, end);
  if (halt) steps.push({ key: "end", n: null, tone: null, sentence: halt, start: end, ms: 0, running: false, queries: [], writes: [] });

  return { steps, totalMs: end, live };
}

// The visitor's list (2026-11-30, inspector plan item 4): what a checker
// reads, and nothing else. The quiet thinking rows go; the searches (with
// their songs and "not used"), the rows that wrote songs, the check and the
// halt stay, renumbered with no gaps. While the run goes, exactly one row is
// running, so the open list never sits silent: the latest running row, kept
// even when it is a quiet one ("Reading the results…"), or — in the gap
// between one step ending and the next starting — a row saying what is
// happening now (`nowLine`, the wait's own line).
export function visitorSteps(list: StepList, nowLine?: string | null): Step[] {
  const all = Array.isArray(list?.steps) ? list.steps : [];
  const rows = all.filter((s) => s.n !== null);
  const halt = all.filter((s) => s.n === null);
  let current: Step | undefined;
  if (list?.live) current = [...rows].reverse().find((s) => s.running);
  const shown = rows
    .filter((s) => !s.quiet || s === current)
    .map((s) => ({ ...s, running: list?.live === true && s === current }));
  if (list?.live && !current) {
    const words = text(nowLine);
    const sentence = words ? (/[….!?]$/.test(words) ? words : `${words}…`) : "Working on it…";
    const at = Math.max(0, fin(list.totalMs) ?? 0);
    shown.push({ key: "now", n: null, tone: "think", sentence, start: at, ms: 0, running: true, queries: [], writes: [] });
  }
  shown.forEach((s, i) => (s.n = i + 1));
  return [...shown, ...halt];
}

// The one sentence about the liner notes, true as far as the card check in
// server/curator.ts goes (noteGroundingReason, wired into a new mixtape's
// run and a one-song replace's — curator-lc.ts generateCard, replaceTrack).
// That check compares the years, lengths and album positions (opens / closes the album) a note states with
// the Spotify search result the AI cited for that song (and "title track"),
// and sends the card back on a mismatch, at most twice: a third mismatch
// ships, which is why the words say "checked", never "correct". A refine gets
// no such check, so its take says so. null while the take runs or when it
// didn't finish.
export function notesLine(log: Pick<RunLog, "kind" | "status"> | null | undefined): string | null {
  if (!log || log.status !== "done") return null;
  if (log.kind === "make") return "Notes are written by the AI. Years, lengths and album positions in them are checked against the Spotify result it cited for that song.";
  if (log.kind === "replace") return "Notes are written by the AI. Years, lengths and album positions in the new one are checked against the Spotify result it cited for that song.";
  if (log.kind === "refine") return "Notes are written by the AI. On a refine, the facts in the new notes are not checked.";
  return null;
}

// a tie on start: the seed, then a call, then what it asked for, then the check
const order = (key: string) => (key === "seed" ? 0 : key.startsWith("think") ? 1 : key.startsWith("batch") ? 2 : 3);

function newMarks(): RunLog["marks"] {
  return { seedAt: null, curateAt: null, firstWriteAt: null, checkAt: null, endAt: null };
}

function thinkSentence(o: {
  log: RunLog;
  kind: RunLog["kind"];
  first: boolean;
  open: boolean;
  running: boolean;
  failed: boolean;
  isWriter: boolean;
  isLastWriter: boolean;
  asked: boolean;
  wrote: number;
  hasWrites: boolean;
}): string {
  const { log, kind, first } = o;
  const note = noteOf(log);
  const playlistOnly = !text(log.ask) && fin(log.marks.seedAt) !== null;
  const read =
    kind === "refine"
      ? note
        ? `Read your note ${quote(note)}`
        : "Read your note"
      : kind === "replace"
        ? "Read the card"
        : playlistOnly
          ? "Read your playlist"
          : "Read your prompt";
  const reading = read.replace(/^Read/, "Reading");
  const songs = (n: number) => plural(n, "song", "songs");
  const writeWords = () => {
    if (kind === "refine") return o.wrote ? `swapped ${songs(o.wrote)}` : "rewrote the notes";
    if (kind === "replace") return o.wrote ? "picked a new song" : "looked for a new song";
    return `chose the ${songs(o.wrote || 8)} and wrote the notes`;
  };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  if (o.running) {
    if (o.hasWrites) return kind === "make" ? "Choosing the songs and writing the notes…" : kind === "refine" ? "Swapping the songs…" : "Picking a new song…";
    return first ? `${reading}…` : "Reading the results…";
  }
  if (o.failed) return "Got no answer, so it tried again";
  if (o.open) {
    // a halt cut it off
    if (o.hasWrites) return kind === "make" ? "Was choosing the songs" : "Was swapping the songs";
    return first ? `Was r${reading.slice(1)}` : "Was reading the results";
  }
  if (o.isWriter && !o.isLastWriter) return kind === "replace" ? "Picked a song; the check sent it back" : "Chose the songs; the check sent some back";
  if (o.isWriter) {
    if (kind === "refine" || kind === "replace") return first && !o.asked ? `${read} and ${writeWords()}` : cap(writeWords());
    return first ? `${read}, ${writeWords()}` : cap(writeWords());
  }
  if (o.asked) return first ? `${read} and chose what to look up` : "Read the results and chose what else to look up";
  return "Thought it over";
}

// ── takes, in words ──

// "Take 2 · “more instrumental” · swapped 2 songs · 12s"
export function takeLine(log: RunLog, opts: { undone?: boolean } = {}): string {
  const take = fin(log?.take);
  const head = take !== null && Number.isInteger(take) && take >= 1 ? `Take ${take}` : "Take";
  const note = noteOf(log);
  const changed = arr<number>(log?.changed).filter((i) => Number.isInteger(i) && i >= 0 && i < 64);
  let what: string;
  if (log?.kind === "refine") what = changed.length ? `swapped ${plural(changed.length, "song", "songs")}` : "rewrote the notes";
  else if (log?.kind === "replace") what = changed.length ? `replaced song ${songNumber(changed[0])}` : "replaced a song";
  else what = "from your prompt";
  const parts = [head];
  if (log?.kind === "refine" && note) parts.push(quote(note));
  if (log?.status === "running") parts.push("in progress");
  else {
    parts.push(what);
    const total = fin(log?.totalMs);
    if (total !== null) parts.push(plainSeconds(total));
    if (opts.undone) parts.push("undone");
  }
  return parts.join(" · ");
}

const plainSeconds = (ms: number) => {
  const s = Math.round(Math.max(0, ms) / 1000);
  if (s < 1) return "under a second";
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ""}`;
};

// The parts of a query's "→ songs 01, 07 (Ólafur Arnalds, result 4 of 10)":
// the card numbers (mono, the caller joins them) and, when the query doesn't
// name a song's artist, who it is and where it sat in the results. With two
// or more songs the aside says which number it is about.
// `asides`: one short clause per song, each its own line under the query
// (2026-11-30: a semicolon chain read as noise); `aside` joins them.
export function songCredits(
  q: StepQuery,
  position: (index: number) => string
): { word: string; nums: string[]; aside: string | null; asides: string[] } {
  const nums = q.songs.map(position);
  const one = nums.length === 1;
  const asides = q.strangers.map((x) => {
    const place = x.rank !== null ? `, result ${x.rank}${x.of !== null ? ` of ${x.of}` : ""}` : "";
    return `${one ? "" : `${position(x.index)}: `}${x.artist}${place}`;
  });
  return { word: one ? "song" : "songs", nums, aside: asides.length ? asides.join("; ") : null, asides };
}
