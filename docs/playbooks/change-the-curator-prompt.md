# Playbook — change the curator prompt

## What counts as a prompt change

Anything the model is sent:

- `SYSTEM` in `server/curator.ts`. New mixtapes and typed refines both use it.
- The extra message of a refine: `adjustMessage` in `server/lc/cardDiff.ts`.
- The prompt of a one-song replace, `replaceSystemFor` in `server/curator.ts`, and
  its message in `server/lc/replaceSong.ts`. It shares SYSTEM's note rules.
- The tool definitions `SEARCH_TOOL`, `CURATOR_TOOL` and `REPLACE_TOOL` in
  `server/curator.ts`.
- The notes that ask for the card at the end of a run, in `server/lc/modelCall.ts`.
- What the tools answer: the search rows, a refused search, and why a card was
  rejected (`server/curator.ts`, `server/noteGrounding.ts` and `server/lc/`).
- `MODEL`.

Read the tool's schema next to any rule you add. A strict schema can forbid what
the prompt demands (`d69f4bb`), and it silently drops limits it can't express
(ADR 0001).

Mark the spec `touches_prompt: true`. The evals run **once**, after review, and a
person reads the result. Nothing loops on it.

## The steps, cheapest first

Run every command from the repo root. Steps 2 and 3 cost money and Spotify
searches, and the live site shares those searches: ask the owner first.
`evals/README.md` explains each eval.

**1. Free checks.**

```sh
npm run typecheck
npm --prefix server test
```

They don't look at the wording. If one fails, the mistake is in the code or the
schema, not in the prompt.

**2. One case**, the one closest to your change: the first command for a new
mixtape, the second if you changed refines. About 8 cents.

```sh
node evals/generate.ts --cases new --only typical-monday-run
node evals/generate.ts --cases edits --only refine-more-upbeat
```

Read the card in the run's `cards.json`. If Spotify's daily quota is used up, you
find out here and not in the middle of the big run.

**3. The whole set.** 58 cards, about $4.60. In this order: the list and an
estimate, free; the run; the rest of it the next day, until it is complete.

```sh
node evals/generate.ts --cases new,edits,privacy --trials 2 --dry-run
node evals/generate.ts --cases new,edits,privacy --trials 2
node evals/generate.ts --resume evals/runs/<run>
```

It stops at 100 live searches, long before the end, so it takes more than one
day. Leave the prompt alone until then: a run can't go on with another prompt.

If you changed only refines or replaces, `--cases edits --trials 2` is enough: 18
cards, about $1.44. If the change touches what goes in the public title and vibe,
also run privacy three times, as a run of its own, because such a mistake is rare
but serious. 18 cards, about $1.44:

```sh
node evals/generate.ts --cases privacy --trials 3
```

**4. Grade.** Free. Grades quote the cards, a new run is not in git and this repo
is public, so give a folder outside it. Grade the last run you want to compare
with in the same command. Grade again after every `--resume`.

```sh
node evals/grade.ts evals/runs/<run> evals/runs/<last run> --out ~/mixtape-grades
```

**5. Report.** Free. Leave out `--old` if there is no earlier run.

```sh
node evals/report.ts <run> --old <last run> --grades ~/mixtape-grades
```

Read every `fail` and every `flagged` card, not only the counts. Exit 0 is not
enough: a gate without data is skipped, and a flag is a question for you.

**6. Are the notes still true?** Only when notes can have changed. A judge answers
this one, for about $0.48 a card, so ask the owner again. It is advice, until it has
been checked against a person's labels. Start with the estimate:

```sh
node evals/graders/judge/run.ts note-truth evals/runs/<run> --out ~/mixtape-grades --dry-run
```

## When the report exits 1

| It says | What to do |
|---|---|
| `✗` beside a gate | Open `<run>/<eval>.json` in the grades folder and read that card. Curator wrong: fix the prompt and start again at step 2. Grader or case wrong: fix that and grade again, for free. Never change the gate: it is the owner's |
| `INCOMPLETE` | Finish the run with `--resume`, then grade it again |
| `OUT OF DATE` | Grade it again |
| `NOTHING MEASURED` | No card arrived, or no grader could decide. Read the errors in `cards.json` |

## A change to the plumbing only

That is the loop, the streaming, the memory or the limits, with nothing new for the
model to read. Six cards are enough, about 50 cents. Then do steps 4 and 5.

```sh
node evals/generate.ts --cases new --limit 3 --trials 2
```

Two trials, because one good run proves nothing.

## Until stage 6: the old judge

It is still the only judge with a measured baseline: `aggregate` in
`evals/thresholds.json`. It reads runs with one trial only, so it needs a run of its
own, on the 19 prompts of `prompts.json`. `aggregate.ts` exits 1 when a threshold
is broken. `grounding.ts` asks if the wrong years were copied from Spotify.

```sh
node evals/generate.ts
node evals/judge.ts evals/runs/<run>
node evals/aggregate.ts evals/runs/<run>
node evals/grounding.ts evals/runs/<run>
```

Measured in August 2026: about 46 cents a card, $5.08 for 11 cards, and about 3
minutes a card. Making the cards took about 90 live searches, the whole quota of a
day.

An example, by this judge, which was never checked against a person's labels: the
new prompt in `928af80` brought invented notes down from 24.0% (18 of 75) to 10.1%
(13 of 129). The second run had more prompts. On the ones both runs had, it was
13.4% (11 of 82), and with one card for each prompt, part of that can be luck. Both
runs are in `evals/runs/`: 2026-08-18 and 2026-08-23.
