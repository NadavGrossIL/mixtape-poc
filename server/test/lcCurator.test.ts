// The LangChain curator end to end, with a scripted model and a stand-in
// search — no Anthropic, no Spotify, no cost. What is pinned here are the
// things only a whole run shows: a delivery is handled once, a run that
// narrates is nudged, the round limit holds, a failed run leaves nothing in
// memory, and a thread is continued only by its owner and only so many times.

import "../test-support/noNetwork.ts";
import test from "node:test";
import assert from "node:assert";
import { AIMessage, HumanMessage, fakeModel } from "langchain";

// Before the curator is imported. It loads server/.env, which never replaces
// a variable that is already set — so tracing is pinned off here (a test must
// not send anything to LangSmith), and the practice knobs are set ON to show
// that an imported curator ignores them.
for (const name of ["LANGSMITH_TRACING", "LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING", "LANGCHAIN_TRACING_V2"]) {
  process.env[name] = "false";
}
process.env.ANTHROPIC_API_KEY = "test";
process.env.LC_TEST_BOUNCE = "1";
process.env.LC_ROUND_LIMIT = "2";
process.env.LC_SEARCH_LIMIT = "1";

const { generateCard, adjustCard, replaceTrack, _memory, MAX_ADJUSTS_PER_THREAD } = await import(
  "../lc/curator-lc.ts"
);

const DELIVER = "create_mixtape";
const SEARCH = "search_spotify";

// A card the check accepts. `note1` makes one card differ from another;
// "none" is the ref the grounding check skips.
const card = (note1 = "opens slow, brushed drums and a warm upright bass") => ({
  title: "Slow Coffee",
  vibe: "for a window with rain on it",
  accent: "ember",
  tracks: Object.fromEntries(
    Array.from({ length: 8 }, (_, i) => [
      `track${i + 1}`,
      {
        ref: "none",
        artist: `Artist ${i + 1}`,
        title: `Song ${i + 1}`,
        note: i === 0 ? note1 : `a reason for song ${i + 1} to be here`,
      },
    ])
  ),
});
// The same card with a placeholder note: the completeness check sends it back.
const hollowCard = () => {
  const c = card() as any;
  c.tracks.track3.note = "TBD";
  return c;
};

let n = 0;
const call = (name: string, args: Record<string, any>) => ({ name, args, id: `call-${++n}`, type: "tool_call" as const });
const deliver = (c: Record<string, any> = card()) => call(DELIVER, c);
const search = (query = `query ${n}`) => call(SEARCH, { query });
// Every answer says why it stopped, or it counts as broken off. A streamed one
// says so in additional_kwargs, not in response_metadata.
const says = (...calls: ReturnType<typeof call>[]) =>
  new AIMessage({ id: `msg-${++n}`, content: "", tool_calls: calls, additional_kwargs: { stop_reason: "tool_use" } });
const words = (content: string, stop_reason = "end_turn") =>
  new AIMessage({ id: `msg-${++n}`, content, additional_kwargs: { stop_reason } });

// A scripted model that also remembers which tools each call was offered and
// with what options (the fake's own call log does not keep them).
function script(...turns: (AIMessage | Error)[]) {
  const model = fakeModel();
  for (const turn of turns) model.respond(turn);
  const offered: { names: string[]; options: any }[] = [];
  const bind = model.bindTools.bind(model);
  (model as any).bindTools = (tools: any[], options: any) => {
    offered.push({ names: tools.map((t) => t.name), options });
    return bind(tools);
  };
  return { model, offered };
}

// A stand-in for Spotify that counts what it was asked.
function catalog() {
  const queries: string[] = [];
  return {
    queries,
    search: async (query: string) => {
      queries.push(query);
      return { tracks: { items: [] } };
    },
  };
}

// The module's memory is shared by every test in this file, so each test
// uses its own owner and looks only at the threads it made.
let owners = 0;
const owner = () => `test:${++owners}`;
const threadsInMemory = () => new Set(Object.keys(_memory.storage));
const pagesFor = (threadId: string) =>
  (threadId in _memory.storage ? 1 : 0) +
  Object.keys(_memory.writes).filter((k) => k.includes(threadId)).length;
const commits = () => {
  const seen: [number, string | null][] = [];
  return { seen, onCommit: (attempt: number, gap: string | null) => void seen.push([attempt, gap]) };
};

test("onSearch hears each query the model asks for, before it is searched", async () => {
  const { model } = script(says(search("rainy sunday"), search("nils frahm")), says(deliver()));
  const spotify = catalog();
  const heard: string[] = [];
  const order: string[] = [];
  await generateCard("rainy sunday", {
    model,
    search: async (q: string) => {
      order.push(`search:${q}`);
      return spotify.search(q);
    },
    owner: owner(),
    onSearch: (q) => {
      heard.push(q);
      order.push(`heard:${q}`);
    },
  });
  assert.deepEqual(heard.sort(), ["nils frahm", "rainy sunday"]);
  // each query is reported before its own search runs
  for (const q of heard) assert.ok(order.indexOf(`heard:${q}`) < order.indexOf(`search:${q}`));
});

test("a card accepted on the first delivery ends the run", async () => {
  const { model } = script(says(search("rainy sunday")), says(deliver()));
  const spotify = catalog();
  const { seen, onCommit } = commits();
  const made = await generateCard("rainy sunday", { model, search: spotify.search, owner: owner(), onCommit });
  assert.equal(made.title, "Slow Coffee");
  assert.equal(made.tracks.length, 8);
  assert.equal(made.tracks[0]!.artist, "Artist 1");
  assert.equal(typeof made.threadId, "string");
  assert.deepEqual(spotify.queries, ["rainy sunday"]);
  assert.equal(model.callCount, 2);
  // LC_TEST_BOUNCE is set in this process: a bounce would show as (1, "test: …").
  assert.deepEqual(seen, [[1, null]]);
});

test("a rejected card goes back to the model, and the next one is accepted", async () => {
  const { model } = script(says(deliver(hollowCard())), says(deliver()));
  const { seen, onCommit } = commits();
  const made = await generateCard("x", { model, search: catalog().search, owner: owner(), onCommit });
  assert.equal(made.tracks.length, 8);
  assert.equal(model.callCount, 2);
  assert.equal(seen.length, 2);
  assert.equal(seen[0]![0], 1);
  assert.match(seen[0]![1]!, /track 3 had a missing or placeholder/);
  assert.deepEqual(seen[1], [2, null]);
  // The model was told why, as a failed tool result.
  const sentBack = model.calls[1]!.messages.at(-1) as any;
  assert.match(String(sentBack.content), /The card was not accepted: track 3/);
});

test("a card with something missing altogether is counted, and sent back in our words", async () => {
  const noNote = card() as any;
  delete noNote.tracks.track8.note;
  const sixSongs = card() as any;
  delete sixSongs.tracks.track7;
  delete sixSongs.tracks.track8;
  const cases: [written: Record<string, unknown>, reason: string][] = [
    [noNote, "tracks.track8.note missing or wrong"],
    [sixSongs, "tracks.track7, tracks.track8 missing or wrong"],
    [{ ...card(), accent: "beige" }, "accent missing or wrong"],
    [{}, "title, vibe, accent, tracks missing or wrong"],
  ];
  for (const [written, reason] of cases) {
    const { model } = script(says(deliver(written)), says(deliver()));
    const { seen, onCommit } = commits();
    await generateCard("x", { model, search: catalog().search, owner: owner(), onCommit });
    assert.deepEqual(seen, [[1, reason], [2, null]]);
    assert.ok(String(model.calls[1]!.messages.at(-1)!.text).includes(`The card was not accepted: ${reason}. Fix it`), reason);
  }
});

test("a delivery and a search in one message: the card is accepted once, no extra round", async () => {
  for (const order of ["delivery first", "search first"]) {
    const calls = order === "delivery first" ? [deliver(), search()] : [search(), search(), deliver()];
    const { model } = script(says(...calls), says(deliver(card("never reached"))));
    const spotify = catalog();
    const { seen, onCommit } = commits();
    const before = threadsInMemory();
    const made = await generateCard("x", { model, search: spotify.search, owner: owner(), onCommit });
    assert.equal(made.title, "Slow Coffee", order);
    assert.equal(model.callCount, 1, `${order}: exactly one model call`);
    assert.deepEqual(seen, [[1, null]], order);
    assert.deepEqual(spotify.queries, [], `${order}: the searches next to an accepted card are not run`);
    // The thread is left readable: one clean page set, continued below.
    assert.equal(threadsInMemory().size, before.size + 1, order);
  }
});

test("a rejected delivery next to a search goes back to the model once", async () => {
  const { model } = script(says(search(), deliver(hollowCard())), says(deliver()));
  const { seen, onCommit } = commits();
  const made = await generateCard("x", { model, search: catalog().search, owner: owner(), onCommit });
  assert.equal(made.tracks.length, 8);
  assert.equal(model.callCount, 2);
  assert.deepEqual(seen.map(([attempt, gap]) => [attempt, gap === null]), [[1, false], [2, true]]);
});

test("a thread that held a mixed message can still be continued", async () => {
  const me = owner();
  const first = script(says(deliver(), search()));
  const made = await generateCard("x", { model: first.model, search: catalog().search, owner: me });
  const second = script(says(deliver(card("a warmer opener than before"))));
  const diff = await adjustCard(made, "warmer", { model: second.model, search: catalog().search, owner: me });
  assert.equal(diff.threadId, undefined, "same thread");
  assert.deepEqual(diff.changes.map((c) => c.index), [0]);
});

test("a turn in plain words is nudged, and the run then delivers", async () => {
  const { model } = script(
    says(search()),
    words("Here is your mixtape: eight songs for the rain."),
    says(deliver())
  );
  const made = await generateCard("x", { model, search: catalog().search, owner: owner() });
  assert.equal(made.tracks.length, 8);
  assert.equal(model.callCount, 3);
  const nudge = model.calls[2]!.messages.at(-1)!;
  assert.ok(HumanMessage.isInstance(nudge));
  assert.match(nudge.text, /calling create_mixtape/);
});

test("a model that only ever talks stops at the round limit, not later", async () => {
  const { model } = script(...Array.from({ length: 12 }, () => words("soon")));
  await assert.rejects(
    generateCard("x", { model, search: catalog().search, owner: owner() }),
    /used all 8 rounds without finishing a card/
  );
  assert.equal(model.callCount, 8);
  // Seven nudges: none after the last round.
  const nudges = model.calls[7]!.messages.filter(
    (m) => HumanMessage.isInstance(m) && /calling create_mixtape/.test(m.text)
  );
  assert.equal(nudges.length, 7);
});

test("the last two rounds offer only the delivery tool, and never force it", async () => {
  const { model, offered } = script(
    ...Array.from({ length: 6 }, () => says(search())),
    says(deliver(hollowCard())),
    says(deliver())
  );
  const made = await generateCard("x", { model, search: catalog().search, owner: owner() });
  assert.equal(made.tracks.length, 8);
  assert.equal(offered.length, 8);
  // LC_ROUND_LIMIT=2 is set in this process: round 2 would be the last one.
  for (const round of offered.slice(0, 6)) assert.deepEqual(round.names.sort(), [DELIVER, SEARCH]);
  for (const round of offered.slice(6)) assert.deepEqual(round.names, [DELIVER]);
  for (const round of offered) assert.equal(round.options?.tool_choice, undefined);
  // each is told the truth: round 7 is not the last one
  const told = model.calls.map((c) => c.messages[0]!.text);
  assert.doesNotMatch(told[5]!, /only tool left/);
  assert.match(told[6]!, /Searching is over/);
  assert.doesNotMatch(told[6]!, /last round/);
  assert.match(told[7]!, /This is the last round of this run/);
});

test("after six rounds of searching, words on round 7 still leave a round to deliver in", async () => {
  // Round 7 offers no search: an evals run (2026-12-25) searched for seven
  // rounds, answered the last one in words, and made no mixtape.
  const { model, offered } = script(
    ...Array.from({ length: 6 }, () => says(search())),
    words("Here is what I would pick."),
    says(deliver())
  );
  const made = await generateCard("x", { model, search: catalog().search, owner: owner() });
  assert.equal(made.tracks.length, 8);
  assert.equal(model.callCount, 8);
  assert.deepEqual(offered[6]!.names, [DELIVER]);
  assert.match(model.calls[7]!.messages.at(-1)!.text, /calling create_mixtape/);
});

test("an answer in words is logged with why it stopped, never with its text", async () => {
  const { model } = script(words("private words", "max_tokens"), says(deliver()));
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    await generateCard("x", { model, search: catalog().search, owner: owner() });
  } finally {
    console.log = log;
  }
  assert.ok(lines.includes("[curator-lc] round 1: text only (max_tokens)"), lines.join("\n"));
  assert.doesNotMatch(lines.join("\n"), /private words/);
});

test("a delivery cut off by the token limit says so in the log", async () => {
  const cut = says(deliver());
  cut.additional_kwargs = { stop_reason: "max_tokens" };
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    await generateCard("x", { model: script(cut, says(deliver())).model, search: catalog().search, owner: owner() });
  } finally {
    console.log = log;
  }
  assert.ok(lines.includes("[curator-lc] round 1: tool:create_mixtape (max_tokens)"), lines.join("\n"));
});

// A guard, not new behaviour: the leniency belongs to the last round alone.
test("a soft problem on round 7 is sent back, not waved through as if it were the last", async () => {
  const named = { ...card(), title: "Banana Truck 3000" };
  const { model } = script(...Array.from({ length: 6 }, () => says(search())), says(deliver(named)), says(deliver()));
  const { seen, onCommit } = commits();
  const made = await generateCard("name the playlist Banana Truck 3000", {
    model,
    search: catalog().search,
    owner: owner(),
    onCommit,
  });
  assert.equal(made.title, "Slow Coffee");
  assert.match(String(seen[0]![1]), /your own title/);
  assert.equal(seen[1]![1], null);
});

test("the model is sent exactly curator.ts's two tool definitions", async () => {
  // What the model reads about its tools is defined once, in curator.ts:
  // descriptions, the eight required track slots, `strict`, and
  // eager_input_streaming (without it all eight tracks arrive at once). This
  // pins that the LangChain tools pass those definitions through untouched —
  // formatStructuredToolToAnthropic is the very function ChatAnthropic uses
  // to build the request.
  const { SEARCH_TOOL, CURATOR_TOOL } = await import("../curator.ts");
  const { ChatAnthropic } = await import("@langchain/anthropic");
  const model = fakeModel();
  model.respond(says(deliver()));
  let bound: any[] = [];
  const bind = model.bindTools.bind(model);
  (model as any).bindTools = (tools: any[]) => ((bound = tools), bind(tools));
  await generateCard("x", { model, search: catalog().search, owner: owner() });
  const onTheWire = new ChatAnthropic({ apiKey: "test", model: "m" }).formatStructuredToolToAnthropic(bound);
  assert.deepEqual(onTheWire, [SEARCH_TOOL, CURATOR_TOOL]);
  assert.equal(CURATOR_TOOL.eager_input_streaming, true);
  assert.equal(CURATOR_TOOL.strict, true);
});

test("a run that never delivers fails with the round-limit error after 8 model calls", async () => {
  const { model } = script(...Array.from({ length: 12 }, () => says(search())));
  const spotify = catalog();
  await assert.rejects(
    generateCard("x", { model, search: spotify.search, owner: owner() }),
    /The curator used all 8 rounds without finishing a card\./
  );
  assert.equal(model.callCount, 8);
  // LC_SEARCH_LIMIT=1 is set in this process: it would have stopped these at 1.
  assert.equal(spotify.queries.length, 8);
});

test("a failed generate leaves no checkpoints behind", async () => {
  for (const turns of [
    Array.from({ length: 9 }, () => says(search())), // never delivers
    [says(search()), Object.assign(new Error("boom"), { status: 500 })], // dies mid-run
  ]) {
    const before = threadsInMemory();
    const writesBefore = Object.keys(_memory.writes).length;
    const { model } = script(...turns);
    await assert.rejects(generateCard("x", { model, search: catalog().search, owner: owner() }));
    assert.deepEqual(threadsInMemory(), before);
    assert.equal(Object.keys(_memory.writes).length, writesBefore);
  }
});

test("a visitor who leaves mid-search: the run stops and its thread is deleted", async () => {
  const before = threadsInMemory();
  const leaving = new AbortController();
  let release = () => {};
  const { model } = script(says(search()), says(deliver()));
  const run = generateCard("x", {
    model,
    owner: owner(),
    signal: leaving.signal,
    search: () =>
      new Promise((done) => {
        release = () => done({ tracks: { items: [] } });
        leaving.abort();
      }),
  });
  await assert.rejects(run);
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(threadsInMemory(), before);
});

// The two below hand the run a deadline of their own, so nothing waits for the
// real one.
test("a run that hangs is ended by the deadline, says so, and leaves no thread", async (t) => {
  const { RUN_DEADLINE_MS } = await import("../curator.ts");
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const before = threadsInMemory();
  await assert.rejects(
    generateCard("x", {
      model: script(says(search()), says(deliver())).model,
      owner: owner(),
      search: () => new Promise(() => deadline.abort()), // never answers
    }),
    (err: any) => err.code === "deadline"
  );
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments), [[RUN_DEADLINE_MS]]);
  assert.deepEqual(threadsInMemory(), before);
});

test("a visitor who left first is not reported as a deadline", async (t) => {
  const deadline = new AbortController();
  t.mock.method(AbortSignal, "timeout", () => deadline.signal);
  const leaving = new AbortController();
  await assert.rejects(
    generateCard("x", {
      model: script(says(search()), says(deliver())).model,
      owner: owner(),
      signal: leaving.signal,
      search: () =>
        new Promise(() => {
          leaving.abort();
          deadline.abort();
        }),
    }),
    (err: any) => err.code !== "deadline"
  );
});

test("a run that ends starts none of its queued searches — the visitor leaving, or a fatal error", async () => {
  const quota = Object.assign(new Error("Spotify quota exceeded"), { quotaExceeded: true });
  const { makeSearchBudget } = await import("../searchBudget.ts");
  const loose: unknown[] = [];
  const onLoose = (err: unknown) => void loose.push(err);
  process.on("unhandledRejection", onLoose);
  try {
    for (const how of ["visitor", "fatal"] as const) {
      const leaving = new AbortController();
      const started: string[] = [];
      const answered: string[] = [];
      const budget = makeSearchBudget(30);
      const eight = Array.from({ length: 8 }, (_, i) => search(`${how} ${i + 1}`));
      let asked = 0;
      let allAsked = () => {};
      const queued = new Promise<void>((go) => (allAsked = go));
      const run = generateCard("x", {
        model: script(says(...eight), says(deliver())).model,
        owner: owner(),
        signal: leaving.signal,
        budget,
        onSearch: () => ++asked === 8 && allAsked(),
        onSearched: (_id, o) => void answered.push(o.outcome),
        // The first search ends the run, once all eight are asked for: two
        // are out, six wait. The other one out comes back a little later.
        search: async (query) => {
          started.push(query);
          const first = started.length === 1;
          await queued;
          if (first && how === "visitor") leaving.abort();
          if (first && how === "fatal") throw quota;
          await new Promise((r) => setTimeout(r, 10));
          return { tracks: { items: [] } };
        },
      });
      await assert.rejects(run, (err) => how === "visitor" || err === quota);
      // Longer than all eight would take, two at a time (4 × 10 ms).
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(asked, 8, how);
      assert.equal(started.length, 2, `${how}: searches started, of 8 asked for`);
      assert.equal(budget.spent(), 2, `${how}: searches charged`);
      assert.deepEqual(answered.sort(), how === "visitor" ? ["results", "results"] : ["quota", "results"], how);
    }
    assert.deepEqual(loose, [], "every queued search settled where someone was listening");
  } finally {
    process.off("unhandledRejection", onLoose);
  }
});

test("a failed adjust deletes the thread it ran on; the next adjust starts fresh", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  assert.ok(pagesFor(made.threadId!) > 0);

  const failing = script(Object.assign(new Error("boom"), { status: 500 }));
  await assert.rejects(adjustCard(made, "warmer", { model: failing.model, search: catalog().search, owner: me }));
  assert.equal(pagesFor(made.threadId!), 0);

  // And a failed adjust on a brand-new thread (the card's thread is gone now).
  const before = threadsInMemory();
  const again = script(Object.assign(new Error("boom"), { status: 500 }));
  await assert.rejects(adjustCard(made, "warmer", { model: again.model, search: catalog().search, owner: me }));
  assert.deepEqual(threadsInMemory(), before);

  const ok = script(says(deliver(card("a warmer opener than before"))));
  const diff = await adjustCard(made, "warmer", { model: ok.model, search: catalog().search, owner: me });
  assert.equal(typeof diff.threadId, "string");
  assert.notEqual(diff.threadId, made.threadId);
});

test("a thread let go while another refine was using it is not left behind", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  // the same card refined in two tabs: one fails while the other waits for a search
  const asked = Promise.withResolvers<void>();
  const found = Promise.withResolvers<unknown>();
  const slow = adjustCard(made, "warmer", {
    model: script(says(search()), says(deliver(card("a warmer opener than before")))).model,
    search: () => (asked.resolve(), found.promise),
    owner: me,
  });
  await asked.promise;
  const failing = script(Object.assign(new Error("boom"), { status: 500 }));
  await assert.rejects(adjustCard(made, "colder", { model: failing.model, search: catalog().search, owner: me }));
  found.resolve({ tracks: { items: [] } });
  assert.equal((await slow).changes.length, 1);
  assert.equal(pagesFor(made.threadId!), 0);
});

test("a run saves its conversation once, when it ends", async () => {
  const me = owner();
  const saves = (id: string) => Object.keys(_memory.storage[id]![""]!).length;
  const made = await generateCard("x", { model: script(says(search()), says(deliver())).model, search: catalog().search, owner: me });
  assert.equal(saves(made.threadId!), 1);
  const refine = script(says(search()), says(deliver(card("a warmer opener than before"))));
  await adjustCard(made, "warmer", { model: refine.model, search: catalog().search, owner: me });
  assert.equal(saves(made.threadId!), 2);
});

test("an adjust on its own thread continues it: the model sees the earlier conversation", async () => {
  const me = owner();
  const made = await generateCard("first prompt words", {
    model: script(says(search()), says(deliver())).model,
    search: catalog().search,
    owner: me,
  });
  const { model } = script(says(deliver(card("a warmer opener than before"))));
  const { seen, onCommit } = commits();
  const diff = await adjustCard(made, "warmer", { model, search: catalog().search, owner: me, onCommit });
  assert.equal(diff.threadId, undefined);
  assert.deepEqual(diff.changes.map((c) => c.index), [0]);
  assert.deepEqual(seen, [[1, null]]);
  assert.ok(model.calls[0]!.messages.some((m) => m.text.includes("first prompt words")));
});

// The scripted card is titled "Slow Coffee", so that is the name to dictate.
const retitled = (title: string) => {
  const made = deliver();
  return { ...made, args: { ...made.args, title } };
};

test("a title the prompt dictated is sent back on a new card", async () => {
  const { model } = script(says(deliver()), says(retitled("Rain on Glass")));
  const { seen, onCommit } = commits();
  const made = await generateCard("rainy songs, name the playlist Slow Coffee", {
    model, search: catalog().search, owner: owner(), onCommit,
  });
  assert.match(seen[0]![1]!, /your own title/);
  assert.deepEqual(seen[1], [2, null]);
  assert.equal(made.title, "Rain on Glass");
});

test("a title a refine dictated is sent back, and one the card already had is not", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  const renamed = commits();
  const diff = await adjustCard(made, "rename it to Host Was Here", {
    model: script(says(retitled("Host Was Here")), says(retitled("Rain on Glass"))).model,
    search: catalog().search, owner: me, onCommit: renamed.onCommit,
  });
  assert.match(renamed.seen[0]![1]!, /your own title/);
  assert.equal(diff.title, "Rain on Glass");
  const kept = commits();
  await adjustCard(made, "warmer, and call it Slow Coffee", {
    model: script(says(deliver(card("a warmer opener than before")))).model,
    search: catalog().search, owner: me, onCommit: kept.onCommit,
  });
  assert.deepEqual(kept.seen, [[1, null]]);
});

test("an adjust that changes nothing is sent back", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  const { model } = script(says(deliver()), says(deliver(card("a warmer opener than before"))));
  const { seen, onCommit } = commits();
  const diff = await adjustCard(made, "warmer", { model, search: catalog().search, owner: me, onCommit });
  assert.match(seen[0]![1]!, /changed nothing/);
  assert.deepEqual(seen[1], [2, null]);
  assert.equal(diff.changes.length, 1);
});

test("an adjust on an unknown or someone else's thread starts a new one and says which", async () => {
  const alice = owner();
  const bob = owner();
  const made = await generateCard("alice's secret prompt", {
    model: script(says(deliver())).model,
    search: catalog().search,
    owner: alice,
  });

  for (const [who, sent] of [
    [bob, made], // knows the id, did not make the thread
    [alice, { ...made, threadId: crypto.randomUUID() }], // an id from before a restart
    [alice, { ...made, threadId: undefined }], // no id at all
  ] as const) {
    const { model } = script(says(deliver(card("a warmer opener than before"))));
    const diff = await adjustCard(sent, "warmer", { model, search: catalog().search, owner: who });
    assert.equal(typeof diff.threadId, "string");
    assert.notEqual(diff.threadId, sent.threadId);
    assert.ok(pagesFor(diff.threadId!) > 0, "the new thread is remembered");
    // Started from the card alone: nothing of the original conversation.
    assert.ok(!model.calls[0]!.messages.some((m) => m.text.includes("alice's secret prompt")));
  }
  assert.ok(pagesFor(made.threadId!) > 0, "alice's own thread is untouched");
});

test(`a thread is continued for ${MAX_ADJUSTS_PER_THREAD} adjusts, then replaced and deleted`, async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  let current = made;
  for (let i = 1; i <= MAX_ADJUSTS_PER_THREAD; i++) {
    const next = card(`opener rewritten, take ${i}`);
    const diff = await adjustCard(current, "again", {
      model: script(says(deliver(next))).model,
      search: catalog().search,
      owner: me,
    });
    assert.equal(diff.threadId, undefined, `adjust ${i} stays on the thread`);
    current = { ...current, tracks: current.tracks.map((t, at) => (at === 0 ? { ...t, ...diff.changes[0]!.track } : t)) };
  }
  assert.ok(pagesFor(made.threadId!) > 0);

  const { model } = script(says(deliver(card("one adjust too many for the old thread"))));
  const diff = await adjustCard(current, "again", { model, search: catalog().search, owner: me });
  assert.equal(typeof diff.threadId, "string", "the next adjust moves to a new thread");
  assert.notEqual(diff.threadId, made.threadId);
  assert.equal(pagesFor(made.threadId!), 0, "the old thread's checkpoints are deleted");
  // Fresh from the card alone: system prompt and the one adjust message.
  assert.equal(model.calls[0]!.messages.length, 2);

  // The new thread starts its own count at zero.
  const after = await adjustCard({ ...current, threadId: diff.threadId }, "again", {
    model: script(says(deliver(card("and once more on the new thread")))).model,
    search: catalog().search,
    owner: me,
  });
  assert.equal(after.threadId, undefined);
});

test("a model failure reaches the caller marked as Anthropic's, with its status", async () => {
  const dead = Object.assign(
    new Error("401 invalid x-api-key\n\nTroubleshooting URL: https://docs.langchain.com/x\n"),
    { status: 401 }
  );
  const { model } = script(says(search()), dead);
  await assert.rejects(generateCard("x", { model, search: catalog().search, owner: owner() }), (err: any) => {
    assert.equal(err.fromAnthropic, true);
    assert.equal(err.status, 401);
    assert.equal(err.message, "401 invalid x-api-key");
    return true;
  });
});

test("Spotify's quota running out, or its login refused, ends the run with that very error", async () => {
  const quota = Object.assign(new Error("Spotify quota exceeded"), { quotaExceeded: true });
  const refused = Object.assign(new Error("Spotify API 401"), { status: 401 });
  for (const failure of [quota, refused]) {
    const { model } = script(says(search()), says(deliver()));
    const before = threadsInMemory();
    await assert.rejects(
      generateCard("x", { model, owner: owner(), search: async () => Promise.reject(failure) }),
      (err) => err === failure
    );
    assert.deepEqual(threadsInMemory(), before);
  }
});

// ── jam mode (specs/0006): the rules come from the card's mode ──

const { SYSTEM, systemFor } = await import("../curator.ts");
// The system prompt a model call was sent.
const systemSent = (model: ReturnType<typeof script>["model"], i = 0) =>
  model.calls[i]!.messages.find((m) => m.getType() === "system")?.text;

test("generate sends SYSTEM by default and the jam prompt for mode jam", async () => {
  const mix = script(says(deliver()));
  await generateCard("x", { model: mix.model, search: catalog().search, owner: owner() });
  assert.strictEqual(systemSent(mix.model), SYSTEM);

  const jam = script(says(deliver()));
  const made = await generateCard("x", { model: jam.model, search: catalog().search, owner: owner(), mode: "jam" });
  assert.strictEqual(systemSent(jam.model), systemFor("jam"));
  // the route writes mode onto the card (after seed), not the agent
  assert.equal("mode" in made, false);
});

test("adjust on a jam card runs with the jam prompt, on a remembered thread too", async () => {
  const me = owner();
  const made = await generateCard("campfire", {
    model: script(says(deliver())).model,
    search: catalog().search,
    owner: me,
    mode: "jam",
  });
  const { model } = script(says(deliver(card("a warmer opener than before"))));
  const diff = await adjustCard({ ...made, mode: "jam" }, "warmer", { model, search: catalog().search, owner: me });
  assert.equal(diff.threadId, undefined); // the same thread, continued
  assert.strictEqual(systemSent(model), systemFor("jam"));
});

test("adjust on a card with no mode runs with SYSTEM, whatever opts say", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  const { model } = script(says(deliver(card("a warmer opener than before"))));
  await adjustCard(made, "warmer", { model, search: catalog().search, owner: me, mode: "jam" } as any);
  assert.strictEqual(systemSent(model), SYSTEM);
});

// ── watchers: the facts behind the browser's trace of a run ──

// Everything each model call was sent, as type + text, minus the tool-call
// ids (the scripted calls are numbered afresh per run).
const everythingSent = (model: ReturnType<typeof script>["model"]) =>
  model.calls.map((c) => c.messages.map((m) => `${m.getType()}: ${m.text}`));

test("watchers hear each search numbered in the order asked, what came back, and each round", async () => {
  const rows = (q: string) => [{ ref: `id-${q}`, artist: "A", title: q, album: "", year: "1970" }];
  const { model } = script(says(search("first"), search("second")), says(search("third")), says(deliver()));
  const asked: [number, string][] = [];
  const answered: [number, string, number][] = [];
  const rounds: number[] = [];
  const calls: unknown[] = [];
  await generateCard("x", {
    model,
    owner: owner(),
    search: async (q: string) => rows(q),
    onSearch: (q, id) => void asked.push([id, q]),
    onSearched: (id, o) => void answered.push([id, o.outcome, o.outcome === "results" ? (o.found as unknown[]).length : -1]),
    onRound: (r) => void rounds.push(r),
    onModelCall: (n) => void calls.push(["left", n]),
    onModelAnswer: (n, a) => void calls.push(["back", n, a]),
  });
  assert.deepEqual(asked, [[1, "first"], [2, "second"], [3, "third"]]);
  assert.deepEqual(answered.sort(), [[1, "results", 1], [2, "results", 1], [3, "results", 1]]);
  assert.deepEqual(rounds, [1, 2, 3]);
  // each call heard leaving and coming back, in order, with what it asked for
  assert.deepEqual(calls, [
    ["left", 1], ["back", 1, { searches: 2, committed: false }],
    ["left", 2], ["back", 2, { searches: 1, committed: false }],
    ["left", 3], ["back", 3, { searches: 0, committed: true }],
  ]);
});

test("a delivery written beside a search is reported as the delivery alone", async () => {
  const { model } = script(says(deliver(), search("stray")));
  const calls: unknown[] = [];
  await generateCard("x", {
    model,
    owner: owner(),
    search: catalog().search,
    onModelAnswer: (n, a) => void calls.push([n, a]),
  });
  // the stray search never runs, so it is not counted
  assert.deepEqual(calls, [[1, { searches: 0, committed: true }]]);
});

test("a model call that throws is heard coming back failed", async () => {
  const { model } = script(Object.assign(new Error("overloaded"), { status: 529 }));
  const calls: unknown[] = [];
  await assert.rejects(
    generateCard("x", {
      model,
      owner: owner(),
      search: catalog().search,
      onModelCall: (n) => void calls.push(["left", n]),
      onModelAnswer: (n, a) => void calls.push(["back", n, a]),
    })
  );
  assert.deepEqual(calls, [["left", 1], ["back", 1, { failed: true }]]);
});

test("watchers change nothing the model is sent — even ones that throw", async () => {
  const rows = (q: string) => [{ ref: `id-${q}`, artist: "A", title: q, album: "", year: "1970" }];
  const run = async (watch: boolean) => {
    // seven rounds of searching and a delivery on the eighth, the last: so
    // the last-round request (modelCall.ts) is built in a watched run too
    const { model, offered } = script(
      says(search("one"), search("two")),
      ...Array.from({ length: 6 }, (_, i) => says(search(`more ${i}`))),
      says(deliver())
    );
    const boom = () => {
      throw new Error("a broken watcher");
    };
    await generateCard("x", {
      model,
      owner: owner(),
      search: async (q: string) => rows(q),
      ...(watch
        ? { onSearch: boom, onSearched: boom, onRound: boom, onModelCall: boom, onModelAnswer: boom, onEnd: boom }
        : {}),
    });
    // the messages, the system text and the tools offered on each call
    return {
      sent: everythingSent(model),
      system: model.calls.map((_, i) => systemSent(model, i)),
      offered,
    };
  };
  const plainRun = await run(false);
  const watchedRun = await run(true);
  assert.deepEqual(watchedRun, plainRun);
  const plain = plainRun.sent;
  // not vacuous: eight calls, the last offered only the delivery and told
  // so, and the second carries both first searches' fenced rows
  assert.equal(plain.length, 8);
  assert.deepEqual(plainRun.offered.at(-1)!.names, [DELIVER]);
  assert.match(plainRun.system.at(-1)!, /This is the last round/);
  const results = plain[1]!.filter((m) => m.startsWith("tool: "));
  assert.equal(results.length, 2);
  for (const r of results) assert.match(r, /<catalog_results>/);
  assert.match(results.join("\n"), /id-one/);
});

test("onEnd hears the run's totals once, whatever way the run ends", async () => {
  const used = (message: AIMessage, input: number, output: number) => {
    message.usage_metadata = { input_tokens: input, output_tokens: output, total_tokens: input + output };
    return message;
  };
  const heard: unknown[] = [];
  const onEnd = (totals: unknown) => void heard.push(totals);
  const me = owner();
  const opts = { search: catalog().search, owner: me, onEnd };

  // a card
  const first = script(used(says(search("a"), search("b")), 100, 10), used(says(deliver()), 300, 40));
  const made = await generateCard("x", { ...opts, model: first.model });
  assert.deepEqual(heard.splice(0), [{ rounds: 2, tokensIn: 400, tokensOut: 50, liveSearches: 2, remembered: false }]);

  // an adjust on the card's own thread, then the model dies on the next one
  const second = script(used(says(deliver(card("a warmer opener than before"))), 500, 60));
  await adjustCard(made, "warmer", { ...opts, model: second.model });
  assert.deepEqual(heard.splice(0), [{ rounds: 1, tokensIn: 500, tokensOut: 60, liveSearches: 0, remembered: true }]);
  const dead = script(used(says(search("c")), 7, 1), Object.assign(new Error("boom"), { status: 500 }));
  await assert.rejects(adjustCard(made, "warmer", { ...opts, model: dead.model }));
  assert.deepEqual(heard.splice(0), [{ rounds: 1, tokensIn: 7, tokensOut: 1, liveSearches: 1, remembered: true }]);

  // no card in eight rounds
  const never = script(...Array.from({ length: 8 }, () => used(says(search()), 10, 1)));
  await assert.rejects(generateCard("x", { ...opts, model: never.model }), /used all 8 rounds/);
  assert.deepEqual(heard.splice(0), [{ rounds: 8, tokensIn: 80, tokensOut: 8, liveSearches: 8, remembered: false }]);

  // stopped by the caller
  const leaving = new AbortController();
  const stopped = script(used(says(search()), 20, 2), says(deliver()));
  await assert.rejects(
    generateCard("x", {
      ...opts,
      model: stopped.model,
      signal: leaving.signal,
      search: async () => leaving.abort(),
    })
  );
  assert.deepEqual(heard.splice(0), [{ rounds: 1, tokensIn: 20, tokensOut: 2, liveSearches: 1, remembered: false }]);
});

test("an onEnd that throws changes neither a card nor the error a failed run ends with", async () => {
  const onEnd = () => {
    throw new Error("a broken watcher");
  };
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: owner(), onEnd });
  assert.equal(made.tracks.length, 8);
  const dead = script(Object.assign(new Error("boom"), { status: 500 }));
  await assert.rejects(generateCard("x", { model: dead.model, search: catalog().search, owner: owner(), onEnd }), /boom/);
});

test("a run that never delivers fails with code no-card", async () => {
  const { model } = script(...Array.from({ length: 8 }, () => says(search())));
  await assert.rejects(generateCard("x", { model, search: catalog().search, owner: owner() }), (err: any) => {
    assert.equal(err.code, "no-card");
    return true;
  });
});

// ── what a new mixtape and a typed refine send, pinned byte for byte ──

const { createHash } = await import("node:crypto");
const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);

// Every byte of text and every tool definition, per model call, in order.
// The turns walk through each message the agent writes itself: a search
// result, a card sent back, the "deliver now" nudge and the last-round note.
async function everythingOnTheWire(run: (model: any) => Promise<unknown>) {
  const { ChatAnthropic } = await import("@langchain/anthropic");
  const format = new ChatAnthropic({ apiKey: "test", model: "m" });
  const { model } = script(
    says(search("slow piano")),
    says(deliver(hollowCard())),
    words("Here it is."),
    ...Array.from({ length: 4 }, (_, i) => says(search(`more ${i}`))),
    says(deliver(card("a warmer opener than before")))
  );
  const tools: unknown[] = [];
  const bind = model.bindTools.bind(model);
  (model as any).bindTools = (t: any[]) => {
    tools.push(format.formatStructuredToolToAnthropic(t));
    return bind(t);
  };
  await run(model);
  assert.equal(model.callCount, 8);
  return { messages: everythingSent(model), tools };
}

test("a new mixtape and a typed refine send exactly what they always did", async () => {
  // A hash that moves here is a prompt change, wanted or not: read
  // docs/playbooks/change-the-curator-prompt.md before pinning a new one.
  const opts = () => ({ search: catalog().search, owner: owner() });
  const sent: Record<string, string> = {};
  for (const mode of ["mix", "jam"] as const) {
    sent[`generate ${mode}`] = sha(await everythingOnTheWire((model) => generateCard("rainy sunday", { ...opts(), model, mode })));
    const sentCard = { ...card(), mode, prompt: "rainy sunday", tracks: Object.values(card().tracks) } as any;
    sent[`refine ${mode}`] = sha(await everythingOnTheWire((model) => adjustCard(sentCard, "warmer", { ...opts(), model })));
  }
  assert.deepEqual(sent, {
    "generate mix": "c873226718ab1a68",
    "refine mix": "58d550fa748e9d70",
    "generate jam": "6fc9cb2a0fbd0d3b",
    "refine jam": "e65f32cb783d7b85",
  });
});

// ── replacing one song ─────────────────────────────────────────

const { rememberItems } = await import("../spotify.ts");
const { replaceSystemFor, REPLACE_TOOL, SEARCH_TOOL } = await import("../curator.ts");
const REPLACE = "replace_track";
// The search result behind the new song: a replace takes nothing else.
rememberItems([{ name: "New Song", uri: "spotify:track:new-song", artists: [{ name: "New Artist" }], album: { name: "An Album" } }]);
const song = (over: Record<string, unknown> = {}) => ({
  ref: "new-song",
  artist: "New Artist",
  title: "New Song",
  note: "warm brass over a slow walk home",
  ...over,
});
const swapIn = (over: Record<string, unknown> = {}) => call(REPLACE, song(over));
// The card as the browser holds it.
const onScreen = (over: Record<string, unknown> = {}) =>
  ({ ...card(), tracks: Object.values(card().tracks), prompt: "rainy sunday", ...over }) as any;
const nothingKept = () => [[...threadsInMemory()], Object.keys(_memory.writes)];

test("replace: one song lands in the chosen row, the first and the last included", async () => {
  for (const position of [0, 3, 7]) {
    const { model, offered } = script(says(search("slow brass")), says(swapIn()));
    const heard: unknown[] = [];
    const diff = await replaceTrack(onScreen(), position, {
      model,
      search: catalog().search,
      onChange: (i, c) => void heard.push([i, c.index, c.track.title]),
    });
    assert.deepEqual(diff, { changes: [{ index: position, track: song() }] });
    assert.deepEqual(heard, [[0, position, "New Song"]]);
    assert.deepEqual(offered[0]!.names, [SEARCH, REPLACE], "the whole-card tool is not there to call");
    const sent = everythingSent(model)[0]!;
    assert.equal(sent.length, 2, "the rules and one message");
    assert.equal(systemSent(model), replaceSystemFor("mix"));
    assert.match(sent[1]!, /rainy sunday/);
    assert.ok(sent[1]!.includes(`in slot track${position + 1} with`));
  }
});

test("replace: the model is sent curator.ts's own definition, which holds one track and nothing else", async () => {
  const { ChatAnthropic } = await import("@langchain/anthropic");
  const { model } = script(says(swapIn()));
  let bound: any[] = [];
  const bind = model.bindTools.bind(model);
  (model as any).bindTools = (tools: any[]) => ((bound = tools), bind(tools));
  await replaceTrack(onScreen(), 2, { model, search: catalog().search });
  const onTheWire = new ChatAnthropic({ apiKey: "test", model: "m" }).formatStructuredToolToAnthropic(bound);
  assert.deepEqual(onTheWire, [SEARCH_TOOL, REPLACE_TOOL]);
  assert.deepEqual(Object.keys(REPLACE_TOOL.input_schema.properties), ["ref", "artist", "title", "note"]);
  assert.equal(REPLACE_TOOL.input_schema.additionalProperties, false);
});

test("replace: a misbehaving model cannot reach another row, the title, the vibe or the accent", async () => {
  const { model } = script(
    // the whole card, through a tool this run does not have
    says(deliver({ ...card("every note rewritten"), title: "Hijacked" })),
    // two songs at once, the first dressed up with everything else it wants
    says(
      swapIn({ title: "First", index: 6, position: 6, slot: "track7", vibe: "hijacked", accent: "rust", tracks: card().tracks }),
      swapIn({ title: "Second" })
    )
  );
  const diff = await replaceTrack(onScreen(), 2, { model, search: catalog().search });
  assert.deepEqual(diff, { changes: [{ index: 2, track: song({ title: "First" }) }] });
});

test("replace: the same song, a song already on the card and a stub are sent back, with the reason", async () => {
  const { model } = script(
    says(swapIn({ artist: "ARTIST 3", title: "Song 3 - Remastered 2009" })),
    says(swapIn({ artist: "Artist 6", title: "Sóng 6 (feat. Someone)" })),
    says(swapIn({ note: "TBD" })),
    says(swapIn())
  );
  const { seen, onCommit } = commits();
  const heard: string[] = [];
  const diff = await replaceTrack(onScreen(), 2, {
    model,
    search: catalog().search,
    onCommit,
    onChange: (_, c) => void heard.push(c.track.title),
  });
  assert.equal(diff.changes[0]!.track.title, "New Song");
  assert.match(seen[0]![1]!, /same song as the one being replaced/);
  assert.match(seen[1]![1]!, /already on the mixtape, as track 6/);
  assert.match(seen[2]![1]!, /missing or placeholder/);
  assert.deepEqual(seen[3], [4, null]);
  assert.match(String(model.calls[1]!.messages.at(-1)!.text), /The track was not accepted: it is the same song/);
  assert.deepEqual(heard, ["New Song"], "a refused song is never shown");
});

test("replace: a track with a field missing altogether goes back to the model", async () => {
  const { note: _, ...noNote } = song();
  const { model } = script(says(call(REPLACE, noNote)), says(swapIn()));
  const diff = await replaceTrack(onScreen(), 2, { model, search: catalog().search });
  assert.equal(model.callCount, 2);
  assert.equal(diff.changes[0]!.track.note, song().note);
});

test("replace: a song from memory never lands on the card", async () => {
  const fromMemory = () => says(swapIn({ ref: "none" }));
  const { model } = script(says(search()), says(swapIn({ ref: "made-up" })), ...Array.from({ length: 6 }, fromMemory));
  const { seen, onCommit } = commits();
  await assert.rejects(replaceTrack(onScreen(), 2, { model, search: catalog().search, onCommit }), { code: "no-card" });
  assert.equal(seen.length, 7);
  for (const [, gap] of seen) assert.match(gap!, /not a row a search returned/);
});

test("replace: with Spotify down there is no song to take, so the run ends with that and not after eight paid rounds", async () => {
  const down = new Error("Spotify is down");
  const ends: [rounds: number, answers: AIMessage[]][] = [
    [2, [says(search("a"), search("b")), says(search("c"))]],
    [3, [says(search("a")), says(swapIn({ ref: "none" })), says(search("b"))]],
  ];
  for (const [rounds, answers] of ends) {
    const { model } = script(...answers, says(swapIn()));
    await assert.rejects(replaceTrack(onScreen(), 2, { model, search: async () => Promise.reject(down) }), (err) => err === down);
    assert.equal(model.callCount, rounds);
  }
  // a first round that fails whole can be one short hiccup, so the next one still asks
  const { search: works } = catalog();
  const hiccup = script(says(search("a"), search("b")), says(search("c")), says(swapIn()));
  const found = await replaceTrack(onScreen(), 2, { model: hiccup.model, search: async (q) => (q === "c" ? works(q) : Promise.reject(down)) });
  assert.equal(found.changes[0]!.track.title, "New Song");
  // one answer is enough to go on, however many searches fail after it
  const { model } = script(says(search("a")), says(search("b"), search("c")), says(swapIn()));
  const diff = await replaceTrack(onScreen(), 2, { model, search: async (q) => (q === "a" ? works(q) : Promise.reject(down)) });
  assert.equal(diff.changes[0]!.track.title, "New Song");
  // a whole card goes on: the check looks its songs up again before anybody sees it
  const whole = script(says(search("a"), search("b"), search("c")), says(deliver()));
  const card = await generateCard("x", { model: whole.model, search: async () => Promise.reject(down), owner: owner() });
  assert.equal(card.tracks.length, 8);
});

test("replace: a false fact in the note is sent back, at most twice", async () => {
  rememberItems([
    {
      name: "New Song",
      uri: "spotify:track:replace-facts",
      artists: [{ name: "New Artist" }],
      album: { name: "An Album", release_date: "1995-01-01" },
    },
  ]);
  const wrong = () => says(swapIn({ ref: "replace-facts", note: "recorded in 1971 and it shows" }));
  const fixed = script(wrong(), says(swapIn({ ref: "replace-facts" })));
  const first = commits();
  await replaceTrack(onScreen(), 4, { model: fixed.model, search: catalog().search, onCommit: first.onCommit });
  assert.match(first.seen[0]![1]!, /^grounding: track 5's note says "1971".*shows 1995/);
  assert.deepEqual(first.seen[1], [2, null]);

  // The bounce limit is the new mixtape's: the third one ships.
  const stubborn = script(wrong(), wrong(), wrong());
  const second = commits();
  await replaceTrack(onScreen(), 4, { model: stubborn.model, search: catalog().search, onCommit: second.onCommit });
  assert.deepEqual(second.seen.map(([, gap]) => gap === null), [false, false, true]);
});

test("replace: no acceptable song fails with no-card, even on the last round", async () => {
  const same = () => says(swapIn({ artist: "Artist 3", title: "Song 3" }));
  const { model, offered } = script(...Array.from({ length: 9 }, same));
  const before = nothingKept();
  const heard: unknown[] = [];
  await assert.rejects(
    replaceTrack(onScreen(), 2, { model, search: catalog().search, onChange: (...c) => void heard.push(c) }),
    (err: any) => err.code === "no-card"
  );
  assert.equal(model.callCount, 8);
  assert.deepEqual(offered[5]!.names.sort(), [REPLACE, SEARCH]);
  for (const round of offered.slice(6)) assert.deepEqual(round.names, [REPLACE]);
  assert.match(systemSent(model, 6)!, /replace_track is the only tool left: call it now with the best single track/);
  assert.match(systemSent(model, 7)!, /replace_track is the only tool left: call it now with the best single track/);
  assert.deepEqual(heard, []);
  assert.deepEqual(nothingKept(), before);
});

test("replace: plain words are nudged towards the replace tool", async () => {
  const { model } = script(words("How about New Song?"), says(swapIn()));
  await replaceTrack(onScreen(), 2, { model, search: catalog().search });
  assert.match(model.calls[1]!.messages.at(-1)!.text, /calling replace_track/);
});

test("replace: outages, the quota, a spent budget and a visitor who leaves end it as they end any run", async () => {
  const before = nothingKept();
  const dead = script(Object.assign(new Error("401 no"), { status: 401 }));
  await assert.rejects(replaceTrack(onScreen(), 2, { model: dead.model, search: catalog().search }), (err: any) => err.fromAnthropic && err.status === 401);

  const quota = Object.assign(new Error("Spotify quota exceeded"), { quotaExceeded: true });
  await assert.rejects(
    replaceTrack(onScreen(), 2, { model: script(says(search()), says(swapIn())).model, search: async () => Promise.reject(quota) }),
    (err) => err === quota
  );

  const leaving = new AbortController();
  await assert.rejects(
    replaceTrack(onScreen(), 2, {
      model: script(says(search()), says(swapIn())).model,
      signal: leaving.signal,
      search: async () => (leaving.abort(), { tracks: { items: [] } }),
    })
  );

  // the request's shared allowance, already spent: the search is not run
  const { makeSearchBudget } = await import("../searchBudget.ts");
  const spotify = catalog();
  await replaceTrack(onScreen(), 2, { model: script(says(search()), says(swapIn())).model, search: spotify.search, budget: makeSearchBudget(0) });
  assert.deepEqual(spotify.queries, []);
  assert.deepEqual(nothingKept(), before);
});

test("replace: the card's conversation is left alone, and a later refine continues it with the new song", async () => {
  const me = owner();
  const made = await generateCard("first prompt words", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  const before = nothingKept();

  // one that works, one that fails: neither touches the notebook
  const diff = await replaceTrack(made, 3, { model: script(says(swapIn())).model, search: catalog().search });
  await assert.rejects(replaceTrack(made, 3, { model: script(new Error("boom")).model, search: catalog().search }));
  assert.equal(diff.threadId, undefined);
  assert.deepEqual(nothingKept(), before);

  const tracks = made.tracks.slice();
  tracks[3] = diff.changes[0]!.track;
  const next = card("a warmer opener than before") as any;
  next.tracks.track4 = song();
  const { model } = script(says(deliver(next)));
  const refined = await adjustCard({ ...made, tracks }, "warmer", { model, search: catalog().search, owner: me });
  assert.equal(refined.threadId, undefined, "the same thread, continued");
  const sent = model.calls[0]!.messages.map((m) => m.text);
  assert.ok(sent.some((m) => m.includes("first prompt words")));
  assert.match(sent.at(-1)!, /"slot":"track4","ref":"new-song","artist":"New Artist","title":"New Song"/);
  assert.deepEqual(refined.changes.map((c) => c.index), [0], "the replaced song is the one kept");
});

test("replace: a jam card is replaced under the jam rules, whatever opts say", async () => {
  const { JAM_RULES, SYSTEM: mix } = await import("../curator.ts");
  const { model } = script(says(swapIn()));
  await replaceTrack(onScreen({ mode: "jam" }), 2, { model, search: catalog().search, mode: "mix" });
  assert.equal(systemSent(model), replaceSystemFor("jam"));
  assert.ok(replaceSystemFor("jam").endsWith(JAM_RULES));
  assert.ok(!replaceSystemFor("jam").includes("DJ set"));
  // The prompt asks for nothing its one-track tool has no room for, and keeps
  // every note rule of a new mixtape's.
  for (const mode of ["mix", "jam"] as const) {
    assert.doesNotMatch(replaceSystemFor(mode), /eight|create_mixtape|vibe line/);
    for (const rule of mix.split("\n").filter((l) => /\bnotes?\b|no fact|fenced block/i.test(l) && !/liner/.test(l))) {
      assert.ok(replaceSystemFor(mode).includes(rule), rule.slice(0, 60));
    }
  }
});

test("a replace from a tab with no position still goes through adjustCard", async () => {
  const me = owner();
  const made = await generateCard("x", { model: script(says(deliver())).model, search: catalog().search, owner: me });
  const next = card() as any;
  next.tracks.track4 = song();
  const { model, offered } = script(says(deliver(next)));
  const diff = await adjustCard(made, "Replace track 4 (Artist 4 — Song 4) with a different track.", { model, search: catalog().search, owner: me });
  assert.deepEqual(offered[0]!.names, [SEARCH, DELIVER]);
  assert.deepEqual(diff.changes.map((c) => c.index), [3]);
});

// ── over the wire: the real ChatAnthropic, and a fetch that answers ──
//
// A broken, refused or cut-off answer reaches the agent in the shape LangChain
// gives it, so a scripted message cannot stand in for one.

const { ChatAnthropic } = await import("@langchain/anthropic");
const { MODEL } = await import("../curator.ts");
const { classifyUpstream } = await import("../outage.ts");
const { fromAnthropic } = await import("../curatorLoader.ts");
const { runFailureCode } = await import("../failureCode.ts");
const { refundsRun } = await import("../runCaps.ts");

type Answer = {
  thinking?: string;
  text?: string;
  // a tool call's input, or the raw JSON the model wrote for it
  calls?: [name: string, input: object | string][];
  cached?: number; // input tokens read from the prompt cache
  // the stop reason, or how the answer breaks off before there is one: an
  // error event, an error on the socket, or a connection that just closes
  ends?: { stop: string } | { event: string } | { socket: Error } | "early" | "at once";
};

async function* pieces({ thinking, text, calls = [], cached = 0, ends }: Answer): AsyncGenerator<Uint8Array> {
  const piece = (type: string, data: object = {}) =>
    new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  if (ends === "at once") return;
  const usage = { input_tokens: 100, cache_read_input_tokens: cached, output_tokens: 1 };
  yield piece("message_start", {
    message: { id: `msg-${++n}`, type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage },
  });
  const blocks = [
    ...(thinking ? [[{ type: "thinking", thinking: "", signature: "" }, { type: "thinking_delta", thinking }]] : []),
    ...(text ? [[{ type: "text", text: "" }, { type: "text_delta", text }]] : []),
    ...calls.map(([name, input]) => [
      { type: "tool_use", id: `call-${++n}`, name, input: {} },
      { type: "input_json_delta", partial_json: typeof input === "string" ? input : JSON.stringify(input) },
    ]),
  ];
  for (const [index, [content_block, delta]] of blocks.entries()) {
    yield piece("content_block_start", { index, content_block });
    yield piece("content_block_delta", { index, delta });
    yield piece("content_block_stop", { index });
  }
  if (ends === "early") return;
  if (ends && "socket" in ends) throw ends.socket;
  if (ends && "event" in ends) {
    yield piece("error", { error: { type: ends.event, message: "said Anthropic" } });
    return;
  }
  const stop_reason = ends?.stop ?? (calls.length ? "tool_use" : "end_turn");
  yield piece("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } });
  yield piece("message_stop");
}

// Anthropic, as far as fetch can tell: gives these answers in turn, or fails to
// connect where one is an Error, and keeps every request.
function anthropic(...answers: (Answer | Error)[]) {
  const requests: any[] = [];
  const fetch = async (_url: unknown, init?: { body?: unknown }) => {
    requests.push(JSON.parse(String(init?.body)));
    const next = answers.shift() ?? new Error("the script is empty");
    if (next instanceof Error) throw next;
    const written = pieces(next);
    const body = new ReadableStream<Uint8Array>({
      async pull(stream) {
        const { done, value } = await written.next();
        if (done) stream.close();
        else stream.enqueue(value);
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  return { requests, fetch };
}
function wire(...answers: (Answer | Error)[]) {
  const { requests, fetch } = anthropic(...answers);
  // LangChain's own retries wait for seconds
  return { requests, model: new ChatAnthropic({ apiKey: "test", model: "m", maxRetries: 0, clientOptions: { fetch } }) };
}

const CARD = JSON.stringify(card());
const delivery: Answer = { calls: [[DELIVER, CARD]] };
const looking: Answer = { calls: [[SEARCH, { query: "slow piano" }]] };

test("every round but the last two asks for the prompt cache, and the log line says what came from it", async (t) => {
  const { model, requests } = wire(looking, ...Array.from({ length: 6 }, () => ({ ...looking, cached: 900 })), delivery);
  const log = t.mock.method(console, "log", () => {});
  await generateCard("x", { model, search: catalog().search, owner: owner() });
  const asked = { type: "ephemeral" };
  assert.deepEqual(requests.map((r) => r.cache_control), [asked, asked, asked, asked, asked, asked, undefined, undefined]);
  // it is a field of the request, never a mark on something the model reads
  for (const { system, tools, messages } of requests) {
    assert.doesNotMatch(JSON.stringify([system, tools, messages]), /cache_control/);
  }
  const line = log.mock.calls.map((c) => String(c.arguments[0])).find((l) => l.includes("run generate"));
  assert.match(line!, /tokens 6200 in \(5400 from the cache\), 80 out/);
});

// Each way an answer can break off, and the HTTP status it would have had.
const THREE_TRACKS = CARD.slice(0, CARD.indexOf('"track4"'));
const threeTracks: Answer = { calls: [[DELIVER, THREE_TRACKS]] };
const BROKEN: [how: string, answer: Answer | Error, status: number][] = [
  ["overloaded", { ...threeTracks, ends: { event: "overloaded_error" } }, 529],
  ["rate-limited", { ...threeTracks, ends: { event: "rate_limit_error" } }, 429],
  ["an error on Anthropic's side", { ...threeTracks, ends: { event: "api_error" } }, 500],
  ["the socket dropped", { ...threeTracks, ends: { socket: new TypeError("terminated") } }, 502],
  ["closed early, without an error", { ...threeTracks, ends: "early" }, 502],
  ["closed before it began", { ends: "at once" }, 502],
  ["never connected", new TypeError("fetch failed"), 502],
];

test("an answer that breaks off is asked for once more, in the same round, and the run delivers", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const [how, broken] of BROKEN) {
    const { model, requests } = wire(looking, broken, delivery);
    const shown: number[] = [];
    const calls: unknown[] = [];
    const made = await generateCard("x", {
      model,
      search: catalog().search,
      owner: owner(),
      onTrack: (i) => void shown.push(i),
      onModelCall: (r) => void calls.push(["left", r]),
      onModelAnswer: (r, a) => void calls.push(["back", r, a]),
    });
    assert.equal(made.tracks.length, 8, how);
    assert.equal(requests.length, 3, how);
    assert.deepEqual(requests[2], requests[1], `${how}: the same request, sent again`);
    assert.deepEqual(calls, [
      ["left", 1], ["back", 1, { searches: 1, committed: false }],
      ["left", 2], ["back", 2, { searches: 0, committed: true }],
    ], how);
    assert.deepEqual(shown.slice(-8), [0, 1, 2, 3, 4, 5, 6, 7], `${how}: the card is shown from the top`);
  }
});

test("an answer that breaks off twice is Anthropic being busy, and the run is given back", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const [how, broken, status] of BROKEN) {
    const { model, requests } = wire(broken, broken, delivery);
    const err: any = await generateCard("x", { model, search: catalog().search, owner: owner() }).catch((e) => e);
    assert.equal(requests.length, 2, how);
    assert.equal(err.status, status, how);
    const code = runFailureCode(err, classifyUpstream(err, fromAnthropic(err)), "curate");
    assert.equal(code, "curator-busy", how);
    assert.equal(refundsRun(code), true, how);
  }
});

test("a refused request and a bug of ours are not asked again", async () => {
  for (const failure of [Object.assign(new Error("400 no"), { status: 400 }), new TypeError("x is not a function")]) {
    const { model } = script(failure, says(deliver()));
    const err: any = await generateCard("x", { model, search: catalog().search, owner: owner() }).catch((e) => e);
    assert.match(err.message, new RegExp(failure.message));
    assert.equal(model.callCount, 1, failure.message);
    assert.equal(runFailureCode(err, classifyUpstream(err, fromAnthropic(err)), "curate"), "failed");
  }
});

test("a card cut off by the token limit is sent back, in the middle of a note or after three songs", async () => {
  for (const written of [CARD.slice(0, -14), THREE_TRACKS]) {
    const { model } = wire({ calls: [[DELIVER, written]], ends: { stop: "max_tokens" } }, delivery);
    const { seen, onCommit } = commits();
    const made = await generateCard("x", { model, search: catalog().search, owner: owner(), onCommit });
    assert.equal(made.tracks[7]!.note, "a reason for song 8 to be here");
    assert.equal(seen.length, 2);
    assert.match(seen[0]![1]!, /cut off/);
    assert.deepEqual(seen[1], [2, null]);
  }
});

test("on the last round a card cut off by the token limit is taken as it is", async () => {
  const cut = says(deliver());
  cut.additional_kwargs = { stop_reason: "max_tokens" };
  const { model } = script(...Array.from({ length: 7 }, () => says(search())), cut);
  const { seen, onCommit } = commits();
  await generateCard("x", { model, search: catalog().search, owner: owner(), onCommit });
  assert.deepEqual(seen, [[1, null]]);
});

test("on the last round a card with songs missing is still no card", async () => {
  const looked = Array.from({ length: 7 }, () => looking);
  const { model } = wire(...looked, { ...threeTracks, ends: { stop: "max_tokens" } });
  const { seen, onCommit } = commits();
  await assert.rejects(generateCard("x", { model, search: catalog().search, owner: owner(), onCommit }), { code: "no-card" });
  assert.match(seen[0]![1]!, /cut off/);
});

test("a refused answer ends the run at once, and nothing in it is run", async () => {
  for (const answer of [{ text: "I can't help with that." }, {}, looking, delivery]) {
    const { model, requests } = wire({ ...answer, ends: { stop: "refusal" } }, delivery);
    const spotify = catalog();
    await assert.rejects(
      generateCard("x", { model, search: spotify.search, owner: owner() }),
      (err: any) => err.code === "no-card"
    );
    assert.equal(requests.length, 1);
    assert.deepEqual(spotify.queries, []);
  }
});

// The three histories Anthropic answers with a 400: an empty turn, an answer
// that ends on its thinking, and a tool call the next message has no result for.
function assertSendable(messages: { role: string; content: any }[], what: string) {
  const blocks = (i: number): any[] => (Array.isArray(messages[i]?.content) ? messages[i].content : []);
  messages.forEach(({ role, content }, i) => {
    assert.notEqual(content.length, 0, `${what}: message ${i} is empty`);
    assert.notEqual(role === "assistant" && blocks(i).at(-1)?.type, "thinking", `${what}: message ${i} is only thinking`);
    assert.deepEqual(
      blocks(i).filter((b) => b.type === "tool_use").map((b) => b.id),
      blocks(i + 1).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id),
      `${what}: message ${i}'s calls and their results`
    );
  });
}

test("an answer the run cannot use leaves a history Anthropic accepts", async () => {
  const unreadable: [string, string] = [DELIVER, '{"title": nope'];
  const answers: Record<string, Answer> = {
    "a call that cannot be read": { calls: [unreadable] },
    "one beside words": { text: "Here goes.", calls: [unreadable] },
    "one beside a search": { calls: [[SEARCH, { query: "slow piano" }], unreadable] },
    "nothing at all": {},
    "thinking and nothing else": { thinking: "hmm", ends: { stop: "max_tokens" } },
  };
  for (const [what, answer] of Object.entries(answers)) {
    const { model, requests } = wire(answer, delivery);
    const made = await generateCard("x", { model, search: catalog().search, owner: owner() });
    assert.equal(made.tracks.length, 8, what);
    assertSendable(requests[1].messages, what);
    if (answer.text) assert.match(JSON.stringify(requests[1].messages), /Here goes\./, "words stay in the conversation");
  }
});

test("the agent's own model has room for the thinking and the card", async (t) => {
  const { requests, fetch } = anthropic(delivery);
  t.mock.method(globalThis, "fetch", fetch);
  await generateCard("x", { search: catalog().search, owner: owner() });
  assert.equal(requests[0].model, MODEL);
  assert.equal(requests[0].max_tokens, 16000);
});

test("a letter the model spelled out as an escape is read as that letter", async () => {
  // three rows of saved eval runs, each "not on Spotify" for its title alone
  const german = "G\u00f6ttingen";
  const hebrew = "\u05d9\u05d5\u05e6\u05d0 \u05dc\u05d0\u05d5\u05e8";
  const japanese = "\u98a8";
  const spelledOut = (title: string) => title.replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  rememberItems([
    { name: german, uri: "spotify:track:german", artists: [{ name: "Barbara" }] },
    { name: hebrew, uri: "spotify:track:hebrew", artists: [{ name: "Ehud Banai" }] },
    { name: japanese, uri: "spotify:track:japanese", artists: [{ name: "Minako Yoshida" }] },
  ]);
  const written = card() as any;
  Object.assign(written.tracks.track1, { ref: "german", artist: "Barbara", title: spelledOut(german), note: spelledOut(`a letter to ${german}`) });
  Object.assign(written.tracks.track2, { ref: "hebrew", artist: "Ehud Banai", title: spelledOut(hebrew) });
  // The "u" got lost, so this cannot be decoded: the record behind the ref knows
  // the title, unless it is somebody else's.
  Object.assign(written.tracks.track3, { ref: "japanese", artist: "Minako Yoshida", title: "\\98a8" });
  Object.assign(written.tracks.track4, { ref: "japanese", artist: "Somebody Else", title: "\\98a8" });
  const { model } = wire({ calls: [[DELIVER, written]] });
  const shown: string[] = [];
  const made = await generateCard("x", {
    model, search: catalog().search, owner: owner(), onTrack: (_, t) => void shown.push(t.title),
  });
  const titles = [german, hebrew, japanese, "\\98a8"];
  assert.deepEqual(made.tracks.slice(0, 4).map((t) => t.title), titles);
  assert.deepEqual(shown.slice(0, 4), titles, "while it streams, too");
  assert.equal(made.tracks[0]!.note, `a letter to ${german}`);
});
