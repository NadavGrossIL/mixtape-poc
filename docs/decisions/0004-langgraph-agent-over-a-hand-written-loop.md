# ADR 0004 — A LangGraph agent instead of the hand-written loop

**Status:** accepted · **Date:** 2026-11-21 (`fc5fb88`, `a58a83a`)

## Context

The curator was a loop written by hand on the Anthropic SDK, and it worked. The
LangChain version did not start as a fix. It started on 2026-11-18 as a way to
learn LangChain: the commit that added the packages calls it "the learning rebuild
of the curator" (`12105cd`). It was then built up until it did what the loop did,
merged behind a switch (PR #19), and made the only curator the same day (PR #24).

## Decision

LangChain and LangGraph run the agent in `server/lc/curator-lc.ts`: the loop, the
memory of each card's conversation, the hooks around a model call, the streaming.
What makes a good card stays in `server/curator.ts` and `server/noteGrounding.ts`,
which never call a model: the prompt, the tool definitions, the fences around
untrusted text, the card check and the limits.

The model reads the same tool definitions the old loop sent. LangChain passes them
on untouched (`extras.providerToolDefinition`), and a test pins what is sent. The
small decisions are pure files beside the agent, each with its own tests.

## Consequences

What it gave:

- A refine continues the conversation that made the card, so the model still knows
  what it searched.
- Limits, closing rounds and progress events are hooks around the loop, not
  branches inside it.
- A scripted model can take Claude's place, so the whole agent is tested offline
  (`server/test/lcCurator.test.ts`).
- The rules can be read and tested without the agent.

What it costs:

- **Behaviour that had to be found out.** A card delivered in the same message as a
  search crashed the run. LangChain brings its own copy of the Anthropic SDK, so
  `instanceof` fails and errors are marked at the model call instead. Tracing starts
  from environment variables alone, so `server/curatorLoader.ts` checks those before
  LangChain loads. The default step limit cut a run at round 5.
- **Ready-made parts that didn't fit.** The call limiter counts a cached search like
  a paid one, so `server/lc/searchStep.ts` replaces it. The structured final answer
  delivered a card in 3 of 6 runs, twice, so the card is delivered through a tool.
- **More to learn.** Four packages, and ideas such as checkpoints and middleware,
  that a reader of the old loop didn't need.
- **The memory is in the process.** A restart loses it, and the next refine starts
  from the card alone.

What was measured is only that it delivers. On each pull request, three prompts ran
twice: 6 of 6 runs delivered a card both times, 5 and then 4 of them on the first
try, in 33 and 38 seconds on average. That is a small sample. A truth check of the
notes and a cost comparison with the old loop were left open.

Rollback is a revert of PR #24.

Sources: PRs #19 and #24; commits `12105cd`, `0bd8a15`, `7fa023e`, `2c13679`,
`be2cf65`, `4dde7f7`; comments in `server/lc/curator-lc.ts` and the files beside it.
