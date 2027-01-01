// reliability: does a card arrive, how often on the first try, how long does
// it take and what does it cost?
//
// The server hands a bad delivery back and the curator fixes it on the next
// turn, so a curator that got worse shows up only as more time and tokens,
// never as a broken card. This is where it shows.
//
// Needs the evidence generate.ts saves from stage 3 on. Older cards have none,
// so they are not graded. A lost run must be saved with its evidence too, or
// it would drop out of the count: `noEvidence` is there to catch that.

import { passAtK, passHatK } from "../../metrics.ts";
import type { Action, CardEntry, Evidence, Finding, Grade, Grader, SavedEntry } from "../types.ts";

// The server's prefix on a rejection about a liner note; every other rejection
// is about the card itself (makeGroundingGate in server/noteGrounding.ts).
const NOTE_FACTS = "grounding: ";

// A card can be saved next to an error: the curator delivered, then matching
// the songs on Spotify failed. The visitor got nothing.
const arrived = (entry: SavedEntry): entry is CardEntry => Boolean(entry.card) && !entry.error;

// Every run that was made: the ones --resume has since replaced come first.
function everyRun(entries: SavedEntry[]): SavedEntry[] {
  return entries.flatMap(({ retried = [], ...entry }) => {
    const { card: _card, error: _error, errorClass: _errorClass, evidence: _evidence, ...which } = entry;
    return [...retried.map((run) => ({ ...which, ...run })), entry];
  });
}

// The quota ended this run: our limit, not the curator's work. The last
// searches are for track links and only leave an error, hence the message.
function stoppedByQuota(entry: SavedEntry, evidence: Evidence): boolean {
  if (arrived(entry)) return false;
  return evidence.searches.some((s) => s.outcome === "quota") || /spotify.*quota/i.test(entry.error ?? "");
}

function findingFor(entry: SavedEntry, evidence: Evidence): Finding | null {
  const { attempts } = evidence;
  const first = attempts[0];
  const n = attempts.length;
  const deliveries = `${n} ${n === 1 ? "delivery" : "deliveries"}`;
  if (arrived(entry)) {
    if (!first) return { kind: "no-attempt-recorded", detail: "a card arrived, but no delivery was saved", text: "" };
    if (first.gap === null) return null;
    return { kind: "first-try-rejected", detail: `card arrived after ${deliveries}`, text: first.gap };
  }
  const why = entry.errorClass ?? "no error class saved";
  if (stoppedByQuota(entry, evidence)) return { kind: "spotify-quota", detail: `stopped by Spotify's daily quota (${why})`, text: entry.error ?? "" };
  return { kind: "never-delivered", detail: `no card after ${deliveries} (${why})`, text: entry.error ?? "" };
}

function grade(entry: SavedEntry): Grade | null {
  const { evidence } = entry;
  if (!evidence) return null;
  const finding = findingFor(entry, evidence);
  const { attempts, rounds, ms, tokens, spotifySearches } = evidence;
  return {
    status: !finding ? "pass" : finding.kind === "no-attempt-recorded" ? "unknown" : "fail",
    findings: finding ? [finding] : [],
    facts: {
      delivered: arrived(entry),
      firstTryAccepted: attempts.length ? attempts[0]!.gap === null : null,
      attempts: attempts.length,
      rejections: attempts.flatMap((a) => (a.gap === null ? [] : [a.gap])),
      rounds,
      ms,
      tokens,
      spotifySearches,
      error: entry.error ?? null,
      errorClass: entry.errorClass ?? null,
    },
  };
}

const reliability: Grader<SavedEntry> = { name: "reliability", gradesFailures: true, grade };

// --- one or more runs -------------------------------------------------------------

type Share = { count: number; of: number; rate: number | null; text: string };
// Nothing to count is "no data", never 0% or 100%.
function share(count: number, of: number): Share {
  return of ? { count, of, rate: Number((count / of).toFixed(4)), text: `${count} of ${of}` } : { count, of, rate: null, text: "no data" };
}

function mean(values: number[]): number | null {
  return values.length ? Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(1)) : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function count(names: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const name of names) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

type Trial = { id: string; action: Action; evidence: Evidence; status: Grade["status"]; kind: string | undefined; error: string | null };

function toTrial(entry: SavedEntry): Trial[] {
  const result = grade(entry);
  if (!result) return [];
  const error = arrived(entry) ? null : `${entry.errorClass ?? "unknown"}: ${entry.error ?? "no message"}`;
  return [{ id: entry.id, action: entry.action ?? "new", evidence: entry.evidence!, status: result.status, kind: result.findings[0]?.kind, error }];
}

// pass@k: does it ever come clean in k trials? pass^k: does it always?
// A lost run counts against the case; one the quota stopped never had its
// chance, so it is shown but left out of k.
function summarizeCase(trials: Trial[], k?: number) {
  const ran = trials.filter((t) => t.kind !== "spotify-quota");
  const passed = ran.filter((t) => t.status === "pass").length;
  const draws = Math.min(k ?? ran.length, ran.length);
  return {
    id: trials[0]!.id,
    action: trials[0]!.action,
    passed: share(passed, ran.length),
    spotifyQuota: trials.length - ran.length,
    k: draws,
    passAtK: passAtK(ran.length, passed, draws),
    passHatK: passHatK(ran.length, passed, draws),
  };
}

// The denominators are the decision here. `passed` is over every trial: a run
// with 3 of 6 lost once read 100%. But a dropped connection is not a rejected
// card, and counting it as one once read as a broken schema, so
// `firstTryAccepted` is only over trials that handed something in. Always show
// `neverDelivered` beside it.
function summarizeGroup(entries: SavedEntry[], k?: number) {
  const trials = entries.flatMap(toTrial);
  const n = trials.length;
  const handedIn = trials.filter((t) => t.evidence.attempts.length > 0);
  const ofKind = (kind: string) => trials.filter((t) => t.kind === kind);
  // a run cut short by the quota would make the curator look fast and cheap
  const timed = trials.filter((t) => t.kind !== "spotify-quota").map((t) => t.evidence);
  const reasons = trials.flatMap((t) => t.evidence.attempts.flatMap((a) => (a.gap === null ? [] : [a.gap])));
  const noteFacts = reasons.filter((r) => r.startsWith(NOTE_FACTS)).length;
  const cases = Map.groupBy(trials, (t) => `${t.action} ${t.id}`);
  const times = timed.map((e) => e.ms);
  return {
    trials: n,
    noEvidence: entries.length - n, // saved without evidence, so not measured
    passed: share(trials.filter((t) => t.status === "pass").length, n),
    delivered: share(trials.filter((t) => t.error === null).length, n),
    neverDelivered: share(ofKind("never-delivered").length, n),
    spotifyQuota: share(ofKind("spotify-quota").length, n),
    unknown: ofKind("no-attempt-recorded").length,
    firstTryAccepted: share(handedIn.filter((t) => t.evidence.attempts[0]!.gap === null).length, handedIn.length),
    ms: times.length ? { median: median(times), max: Math.max(...times) } : null,
    meanTokens: timed.length ? { in: mean(timed.map((e) => e.tokens.in))!, out: mean(timed.map((e) => e.tokens.out))! } : null,
    meanSearches: mean(timed.map((e) => e.spotifySearches)),
    rejections: { noteFacts, card: reasons.length - noteFacts, reasons: count(reasons) },
    errors: count(trials.flatMap((t) => (t.error === null ? [] : [t.error]))),
    cases: [...cases.values()].map((list) => summarizeCase(list, k)),
  };
}

// k: how many trials in a row pass@k and pass^k ask about. Left out, it is
// every trial the case had.
function summarizeReliability(saved: SavedEntry[], k?: number) {
  const entries = everyRun(saved);
  const of = (action: Action) => summarizeGroup(entries.filter((e) => (e.action ?? "new") === action), k);
  return { all: summarizeGroup(entries, k), new: of("new"), refine: of("refine"), replace: of("replace") };
}

export { arrived, everyRun, reliability, summarizeReliability };
