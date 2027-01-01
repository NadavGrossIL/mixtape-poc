// The curator's runs, streamed: make a mixtape, and refine one or replace a
// song in it. Both routes check what was asked, then hand their own middle part
// to streamRun, which does everything the two have in common.

import { Router } from "express";
import type { Request, Response } from "express";
import type { AppContext } from "../app.ts";
import { today } from "../caps.ts";
import * as curator from "../curator.ts";
import { fromAnthropic } from "../curatorLoader.ts";
import type { RunWatchers } from "../curatorLoader.ts";
import { errorMessage, isQuotaError, messageOf } from "../errors.ts";
import { runFailureCode } from "../failureCode.ts";
import { startHeartbeat } from "../heartbeat.ts";
import { textField } from "../http/body.ts";
import { asyncRoute } from "../http/errors.ts";
import { displayNameOf, readerFor, whoLabel } from "../http/identity.ts";
import { hangUpSignal, playMock, sendEvent, startStream } from "../http/sse.ts";
import { adjustMode, generateMode } from "../jamMode.ts";
import * as mockRuns from "../mockRuns.ts";
import { replacePosition } from "../replacePosition.ts";
import { refundsRun, type RunKind } from "../runCaps.ts";
import { makeRunTrace, type Phase } from "../runTrace.ts";
import { makeSearchBudget, type SearchBudget } from "../searchBudget.ts";
import { REQUEST_SEARCH_BUDGET, mergeAdjust, resolveChanges } from "../sharedRun.ts";
import { adjustedShareCard, toShareCard } from "../shares.ts";
import * as spotify from "../spotify.ts";
import { parentFor } from "../trustedCards.ts";
import { WireCardSchema } from "../wire.ts";
import { shelfKey } from "./shared.ts";

// Body-field caps, for the reason the whole body has one (http/security.ts):
// the curator's message array only grows, so anything long is paid for once per
// turn of the agent loop. These are the generous end of what a person types; a
// card is 8 tracks by construction and the margin is only there so a future
// format change doesn't refuse real ones.
const MAX_PROMPT_CHARS = 2000;
const MAX_ADJUSTMENT_CHARS = 2000;
const MAX_CARD_TRACKS = 50;
// The seed playlist's own name rides into the prompt. Trimmed rather than
// refused: a long one is not an attack, it is a person with a long playlist
// name.
const MAX_SEED_NAME_CHARS = 200;

// How each kind of run is filed: the runs page knows two kinds, and the usage
// list and the funnel have their own names for them.
const FILED = {
  mixtape: { book: "new", usage: "generation", metric: "prompts" },
  refine: { book: "refine", usage: "adjust", metric: "adjusts" },
  replace: { book: "refine", usage: "adjust", metric: "adjusts" },
} as const;

type RunSpec = {
  // which daily allowance it spends (runCaps.ts)
  kind: RunKind;
  // the [scope] of its log lines
  log: string;
  // the words the runs book keeps
  asked: string;
  // what the visitor reads when no better cause is known
  failed: string;
};

// What a run's own part gets to work with.
type Run = {
  user: string;
  // aborts when the visitor hangs up or presses STOP
  signal: AbortSignal;
  // One search allowance for the whole request: the curator spends from it
  // while it searches, the check spends what is left (searchBudget.ts).
  budget: SearchBudget;
  trace: ReturnType<typeof makeRunTrace>;
  send(event: string, data?: unknown): void;
  // names the phase an error frame would blame
  enter(phase: Phase): void;
  // the curator's progress, sent on as it happens
  watchers: RunWatchers;
  // waits for the curator's answer
  curate<T>(answer: Promise<T>): Promise<T>;
  // spotify.resolveTracks' progress; `row` is the song's place on the card
  onCheck(row: (i: number) => number): (event: string, payload: { index: number }) => void;
};

export function runRoutes(ctx: AppContext): Router {
  const { agent, who, gate, sameOriginOnly, mock, runCaps, metrics, runsBook, usage, outages, trustedCards } = ctx;
  const router = Router();

  // The life of one run around the work: refuse it or count it, open the
  // stream, do the work, and end in one `done` or one honest `error`.
  async function streamRun(req: Request, res: Response, spec: RunSpec, work: (run: Run) => Promise<unknown>) {
    const { kind, log } = spec;
    const filed = FILED[kind];

    if (!curator.anthropicConfigured()) {
      // Counted, unlike the 400s before it: a missing or rotated key fails
      // every visitor, and an unconfigured server reading `0 errors` is the
      // blind spot the funnel exists to close. The 400s are the visitor's typo.
      metrics.count("errors");
      runsBook.refused(filed.book, "curator-offline");
      return res
        .status(500)
        .json({ error: "ANTHROPIC_API_KEY is not configured on the server.", code: "curator-offline" });
    }
    const user = who.callerIdentity(req, res); // may set a cookie: before the stream's headers
    const ip = String(req.ip);
    const refusal = runCaps.verdict(user, ip, today(), kind);
    if (refusal) {
      metrics.count("capped");
      runsBook.refused(filed.book, refusal.code);
      return res.status(429).json({ error: refusal.line, code: refusal.code });
    }
    // Counted before the paid work starts. `refund` gives it back, once, if the
    // run then fails on our side.
    const refund = runCaps.count(user, ip, today(), kind);
    usage.record(user, displayNameOf(user), filed.usage);
    metrics.count(filed.metric);

    startStream(res);
    startHeartbeat(res);
    // The runs book watches this run: every event sent is handed to its record,
    // and the stream's close ends it.
    const record = runsBook.start(filed.book, spec.asked);
    res.once("close", () => record.closed());
    const signal = hangUpSignal(res);
    const trace = makeRunTrace();
    let phase: Phase = "curate";
    const send = (event: string, data?: unknown) => {
      record.event(event, data);
      sendEvent(res, event, data);
    };

    const run: Run = {
      user,
      signal,
      budget: makeSearchBudget(REQUEST_SEARCH_BUDGET),
      trace,
      send,
      enter(next) {
        phase = next;
        trace.enter(next);
      },
      watchers: {
        // What the agent is looking up, as it asks: the waiting screen's first
        // real lines. The query is the model's own words about the visitor's
        // own prompt; the trace caps its length. `searched` follows with what
        // came back, joined on `id`.
        onSearch: (query, id) => send("search", trace.asked(id, query)),
        onSearched: (id, o, timing) => send("searched", trace.answered(id, o, timing)),
        onRound: (n) => trace.round(n),
        onModelCall: (n) => send("round", trace.modelCall(n)),
        onModelAnswer: (n, a) => send("rounded", trace.modelAnswer(n, a)),
        // the owner's record only: what a run cost is not the visitor's business
        onEnd: (totals) => record.tokens(totals),
      },
      async curate(answer) {
        const result = await answer;
        // The model answered: whatever /healthz remembered about the key is
        // stale. Cleared before the check, so a Spotify failure after this
        // point doesn't keep blaming a key that just worked.
        outages.clear();
        return result;
      },
      onCheck: (row) => (event, payload) => {
        if (event === "resolving") trace.checking(payload.index);
        else if (event === "resolved") trace.checked(payload.index);
        send(event, { ...payload, index: row(payload.index) });
      },
    };

    try {
      const done = await work(run);
      if (done) send("done", done);
    } catch (err) {
      if (signal.aborted) {
        console.log(`[${log}] client disconnected — stopped`);
        return res.end();
      }
      metrics.count("errors");
      console.error(`[${log}] failed:`, errorMessage(err));
      // Classify before choosing copy: an Anthropic auth or billing failure is
      // remembered for /healthz and told to the visitor as "our side, not
      // yours"; a rate limit or overload as "busy". Neither is "try the same
      // prompt again".
      const upstream = outages.note(err, fromAnthropic(err));
      const code = runFailureCode(err, upstream, phase, readerFor(user) !== spotify.hostUser());
      const quota = isQuotaError(err);
      send("error", {
        // Quota exhaustion is a wait-until-tomorrow condition, not a bug to
        // retry into — say so, or the obvious response is to hammer the button.
        message: quota ? "Spotify's daily limit for this app is used up." : (upstream.message ?? spec.failed),
        code,
        phase,
        ...(quota ? { quota: true } : {}),
        // sent only when the visitor's allowance really was given back
        ...(refundsRun(code) && refund() ? { refunded: true } : {}),
        // the message IS the whole story: the client shows it as the headline
        ...(upstream.message ? { outage: true } : {}),
        // The raw upstream message ("Spotify API 502 on /v1/search: …") is for
        // the owner alone; internals are not owed to a stranger. It is in the
        // log either way.
        ...((await who.isOwner(req)) ? { detail: messageOf(err) } : {}),
      });
    }
    res.end();
  }

  // The seed playlist's tracks, or null after telling the visitor it is empty.
  async function readSeed(run: Run, id: string, pickedName: string) {
    // before the first Spotify read, so a link that can't be read fails as the
    // seed's failure
    run.enter("seed");
    const reader = readerFor(run.user);
    // a pasted link: the client only knows the id
    const name = pickedName || (await spotify.getPlaylistMeta(id, reader, run.signal)).name || "";
    run.send("seeding", { name });
    const { tracks, total } = await spotify.getSeedTracks(id, reader, run.signal);
    if (tracks.length === 0) {
      metrics.count("errors");
      run.send("error", {
        message: "Couldn't read that playlist — it may be empty.",
        code: "seed-unreadable",
        phase: "seed",
      });
      return null;
    }
    run.send("seeded", { count: tracks.length, total });
    return { name: name || "this playlist", tracks, total };
  }

  // Make a mixtape. Emits, in order:
  //   [seeding → seeded (when a seed playlist is set)]
  //   → curating → round / rounded (per model call) with search / searched
  //     (per search) and track (per track, as the model writes it) between them
  //   → curated (count)
  //   → resolving / resolved (per track) → done (full card + trace) | error
  // `trace` on done (runTrace.ts) joins each song to the searches that returned
  // it; `code` on error (failureCode.ts) is the one cause.
  router.post("/api/generate/stream", sameOriginOnly, asyncRoute(async (req, res) => {
    const prompt = textField(req.body?.prompt);
    // seed: { id, name } — an existing playlist to build "in the spirit of".
    // The id comes from the picker, or is parsed out of a pasted link; the name
    // is the client's display text and is looked up when missing.
    const seedRaw = textField(req.body?.seed?.id);
    const seedText = textField(req.body?.seed?.name);
    if (prompt === null || seedRaw === null || seedText === null) {
      return res.status(400).json({ error: "The prompt and the playlist must be text.", code: "invalid" });
    }
    const seedId = (seedRaw && spotify.parsePlaylistRef(seedRaw)) || "";
    const seedName = seedText.slice(0, MAX_SEED_NAME_CHARS);
    if (seedRaw && !seedId) {
      return res.status(400).json({ error: "That doesn't look like a Spotify playlist link.", code: "invalid" });
    }
    if (!prompt && !seedId) {
      return res.status(400).json({ error: "Missing prompt", code: "invalid" });
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
      return res.status(400).json({
        error: `That prompt is too long — keep it under ${MAX_PROMPT_CHARS} characters.`,
        code: "invalid",
      });
    }
    const mode = generateMode(req.body?.mode, gate.jamAllowedFor(req));
    if (typeof mode !== "string") return res.status(400).json({ error: mode.error, code: "invalid" });
    if (mock) {
      const events = mockRuns.planGenerate(mock.recordings.generate, prompt, { mode });
      const label = `generate (${mockRuns.generateScenario(prompt)})`;
      return playMock(res, { speed: mock.speed, events, label });
    }

    const spec: RunSpec = {
      kind: "mixtape",
      log: "generate/stream",
      asked: prompt || `in the spirit of ${seedName || "a playlist"}`,
      failed: "Generation failed.",
    };
    await streamRun(req, res, spec, async (run) => {
      const seed = seedId ? await readSeed(run, seedId, seedName) : null;
      if (seedId && !seed) return null;
      console.log(
        `[generate/stream] (${whoLabel(run.user)}) prompt=${JSON.stringify(prompt)}` + (seedId ? ` seed=${seedId}` : "")
      );
      run.enter("curate");
      run.send("curating", { prompt });
      const card = await run.curate(
        agent.generateCard(prompt, {
          seed,
          signal: run.signal,
          budget: run.budget,
          owner: run.user,
          mode,
          onTrack: (index, t) => run.send("track", { index, artist: t.artist, title: t.title }),
          ...run.watchers,
        })
      );
      run.send("curated", { count: card.tracks.length, title: card.title, rounds: run.trace.rounds() });
      run.enter("check");
      card.tracks = await spotify.resolveTracks(card.tracks, 3, run.onCheck((i) => i), run.signal, run.budget);
      run.signal.throwIfAborted(); // the visitor left: nothing below is for them
      card.prompt = prompt;
      if (seed) card.seed = { id: seedId, name: seed.name };
      if (mode === "jam") card.mode = "jam"; // a mix card carries none (wire.ts)
      const verified = card.tracks.filter((t) => t.resolved).length;
      console.log(`[generate/stream] done: "${card.title}" — ${verified}/${card.tracks.length} verified on Spotify`);
      metrics.count("generated");
      trustedCards.add(shelfKey(card.title, card.vibe), toShareCard(card));
      // the trace goes beside the card, never on it: the card is wire-checked,
      // trusted and shared (wire.ts, trustedCards.ts)
      return { card, verified, trace: run.trace.report(card.tracks.map((t, index) => ({ ...t, index }))) };
    });
  }));

  // Change a card: a typed refine, or one song replaced. Body: { card,
  // adjustment, kind?, position? }; `position` (from 0) is the row a "replace" is
  // for. The client's card is authoritative, since the visitor may have dragged
  // its rows. Emits, in order:
  //   adjusting → round / rounded, search / searched (as above) and change (per
  //   change, as the model writes it) → adjusted (count)
  //   → resolving / resolved (changed rows only) → done (merged card + the
  //   changed rows' trace) | error
  //
  // On a refine the model writes the whole card again, and code works out what
  // really changed (lc/cardDiff.ts). Only those rows are replaced and looked up
  // on Spotify; every other row stays exactly the object the client sent.
  router.post("/api/adjust/stream", sameOriginOnly, asyncRoute(async (req, res) => {
    const adjustment = textField(req.body?.adjustment);
    if (!adjustment || !req.body?.card) {
      return res.status(400).json({ error: "Missing card or adjustment", code: "invalid" });
    }
    if (adjustment.length > MAX_ADJUSTMENT_CHARS) {
      return res.status(400).json({
        error: `That note is too long — keep it under ${MAX_ADJUSTMENT_CHARS} characters.`,
        code: "invalid",
      });
    }
    // Checked against the shape this server sends (wire.ts) before anything is
    // spent on it, and only the parsed copy is used from here on, so fields the
    // caller added are dropped, not echoed.
    const parsedCard = WireCardSchema.safeParse(req.body.card);
    if (!parsedCard.success) {
      return res.status(400).json({ error: "That card doesn't look like a mixtape.", code: "invalid" });
    }
    const card = parsedCard.data;
    if (card.tracks.length === 0) {
      return res.status(400).json({ error: "Missing card or adjustment", code: "invalid" });
    }
    if (card.tracks.length > MAX_CARD_TRACKS) {
      return res.status(400).json({ error: "That card has too many tracks.", code: "invalid" });
    }
    // which allowance this spends (runCaps.ts): the per-song button says
    // "replace"; anything else, or nothing, is a typed refine
    const kind = req.body?.kind === "replace" ? "replace" : "refine";
    const position = kind === "replace" ? replacePosition(req.body.position, card.tracks.length) : null;
    if (position !== null && typeof position !== "number") {
      return res.status(400).json({ error: position.error, code: "invalid" });
    }
    // The mode is the card's, never the body's, and it is guarded here too: the
    // card is the browser's, so with jam mode off a hand-edited jam card is
    // refused before anything is counted. The curator reads card.mode itself.
    const mode = adjustMode(card, gate.jamAllowedFor(req));
    if (typeof mode !== "string") return res.status(400).json({ error: mode.error, code: "invalid" });
    if (mock) {
      const events = mockRuns.planAdjust(mock.recordings, card, adjustment, kind, position);
      return playMock(res, { speed: mock.speed, events, label: kind });
    }

    const spec: RunSpec = { kind, log: "adjust/stream", asked: adjustment, failed: "Adjustment failed." };
    await streamRun(req, res, spec, async (run) => {
      console.log(`[adjust/stream] (${whoLabel(run.user)}) adjustment=${JSON.stringify(adjustment)}`);
      run.enter("curate");
      run.send("adjusting", { adjustment });
      const opts: Parameters<typeof agent.adjustCard>[2] = {
        signal: run.signal,
        budget: run.budget,
        owner: run.user,
        onChange: (_, c) => run.send("change", { index: c.index, artist: c.track.artist, title: c.track.title }),
        ...run.watchers,
      };
      const diff = await run.curate(
        position === null ? agent.adjustCard(card, adjustment, opts) : agent.replaceTrack(card, position, opts)
      );
      run.send("adjusted", { count: diff.changes.length, rounds: run.trace.rounds() });
      run.enter("check");
      const resolved = await resolveChanges(diff, spotify.resolveTracks, {
        onProgress: run.onCheck((i) => diff.changes[i]!.index),
        signal: run.signal,
        budget: run.budget,
      });
      run.signal.throwIfAborted();
      const merged = mergeAdjust(card, diff, position, resolved);
      // The trusted copy is built from the trusted parent plus what the curator
      // wrote just now, not from the card the browser sent (shares.ts). No
      // trusted parent, no copy: otherwise one refine could buy anyone's own
      // text a place on the public shelf. The parent is the version the browser
      // holds, which after an undo is not the newest, and is kept as the undo
      // target (trustedCards.ts).
      const parent = parentFor(trustedCards.versions(shelfKey(card.title, card.vibe)), card);
      trustedCards.add(
        shelfKey(merged.title, merged.vibe),
        adjustedShareCard(parent, merged, new Set(diff.changes.map((c) => c.index)), diff),
        parent
      );
      return {
        card: merged,
        verified: merged.tracks.filter((t) => t.resolved).length,
        trace: run.trace.report(diff.changes.map((c) => ({ ...merged.tracks[c.index]!, index: c.index }))),
      };
    });
  }));

  return router;
}
