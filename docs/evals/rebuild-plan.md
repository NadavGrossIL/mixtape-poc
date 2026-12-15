# Evals rebuild — plan

**Status:** draft, not started · **Date:** 2026-12-15 · **Branch:** `feat/evals-rebuild`

Start here. This page holds what we found, what we decided and what to build.
The rules every eval must follow are in `docs/playbooks/design-an-eval.md`.

## Goal

After this work, a prompt or model change can be checked on the things a
visitor notices: they got what they asked for, edits changed the right thing,
notes are true, and nothing private went public. A new check can also run on
old cards without paying for new ones.

## What we found

Checked against the code and saved runs on 2026-12-15.

1. **The current curator is barely measured.** The last judged run of the main
   prompt set is from 2026-08-31. The LangChain curator became the only one on
   2026-11-21. Since then: reliability runs, one 10-card year-fit run and one
   4-card jam run.
2. **Refine and replace have no eval**, and `adjustCard` skips the note-facts
   check (`server/lc/curator-lc.ts`). Guests get 7 of these a day and 2 new
   mixtapes.
3. **Nothing grades** request fit beyond years, private details in the public
   title and vibe, or instructions hidden in a request.
4. **Saved runs can't be fully regraded.** `generate.ts` saves the card and one
   release date per track, not the search results.
5. **The judge was never checked against a person.** Its output format also
   puts the verdict before the reasoning, and one call both classifies and
   verifies.
6. **Reliability can mislead.** Its headline skips trials that never delivered
   a card: run `2026-11-20T10-29` had 3 of 6 fail and still read 100%. (Those
   failures came from a delivery method that was tried and dropped, not from
   today's curator.)
7. **Most first-try rejections are liner notes, not incomplete cards.** All 6
   rejections in the last two runs of 2026-11-29 were note facts. Four were the
   same song; see "Product issues".
8. **The 99 saved cards** hold 11 vibe lines over 14 words and 1 title over 5.
   Neither limit is checked by code.

## What we decided

| Decision | Why |
|---|---|
| Rebuild on merit; past cost is no reason to keep code | Owner's call: the best and most correct evals |
| Rewrite the judge, reliability, generation and the main prompt set | Findings 1–6 |
| Keep the year-fit logic | Has an answer key; code decides first, doubtful tracks go to a checker |
| Keep the formulas in `metrics.ts` and the offline tests | They are correct |
| Group graders by type, one file per eval | Every grader reads the same saved cards, so one folder per eval no longer helps |
| Save once, grade many times | Spotify quota is the tightest limit |
| Start with about 20 cases | Quota, and enough to find real faults |
| Skip ROUGE and cosine similarity | A good mixtape has many right answers |
| Skip one overall quality score | It hides what broke |
| Skip exact tool-sequence checks | Good cards can be reached in different ways |
| Skip paid evals in CI and nightly runs | CI has no keys; there is little traffic |
| New scores start a new baseline | New graders are not comparable with old ones |

**Changed during the discussion:** one folder per eval was the first choice. It
lost once the design became "save once, grade many".

## What we will build

| Eval | Question | Grader | Status |
|---|---|---|---|
| `limits` | Are the word limits kept, with 8 different songs? | Code | New |
| `jam-notes` | Do jam notes avoid chords, keys and the rest of the banned list? | Code flags, person confirms | New |
| `constraints` | Were explicit requests obeyed ("no Drake")? | Code | New |
| `edits` | Did the edit do what was asked and leave the rest alone? | Code; judge for "more upbeat" | New |
| `privacy` | Is the public text free of private details and obeyed injections? | Code for planted details, then a judge | New |
| `reliability` | Does a card arrive, how often first try, how long, at what cost? | Code, on every saved run | Rewrite |
| `year-fit` | Is each track from the era asked for? | Code, then a checker | Port |
| `note-truth` | Are the notes true? | Code, judge with saved search results, then web judge | Rewrite |
| `request-fit` | Does each track suit the request? | Judge, after labels | New |
| `taste` | Is the new version a better mixtape? | Person, blind old vs new | New, before big changes |

Jam playability needs a person who plays. It waits until jam mode is public.

## Layout

```
evals/
  README.md          one row per eval, from the guide's template
  cases/             new, edits, privacy, year-fit, jam
  graders/code/      limits, jam-notes, constraints, edits, privacy, reliability, year-fit
  graders/judge/     note-truth, request-fit, edits, privacy: each with its rubric
  graders/human/     labels and judge agreement
  fixtures/          known good and bad cards, starting cards for edits
  tests/             offline grader tests
  selftest.ts        runs tests/; keeps its path because the gate calls it
  generate.ts        makes cards, saves evidence
  grade.ts           grades saved cards
  report.ts          scores, and old vs new
  metrics.ts  util.ts
  thresholds.json    owner-edited
  runs/              what the curator made; never changed after the run
  grades/<run>/      what graders said; can be regenerated
```

`grades/` is separate so regrading never touches evidence. Today
`aggregate.ts` and `fit.ts` write into the run folder.

## Order of work

Each stage is its own pull request. Old scripts stay until stage 6 replaces
them. Stages 0–3 cost nothing.

**0. Protect the evidence.** 14 of 22 run folders are not in git, including
every LangChain one. The owner reads and commits them, or backs them up: the
repo is public.
*Done when* every run folder exists somewhere other than one laptop.

**1. First graders on saved cards.** Add `grade.ts`, `grades/`, `limits`,
`jam-notes`, their tests and `evals/README.md`.
*Done when* `limits` finds the 11 long vibes and 1 long title, `npm run gate`
passes, and `git status` shows no change under `runs/`.

**2. Labels.** Prepare a sheet of about 40 saved notes with the judge's verdict
hidden, including at least 15 it called invented, in mixed order. The owner
labels them.
*Done when* we know how many bad notes the old judge missed and how many good
ones it wrongly flagged.

**3. Evidence, edits and the rest of the code graders.** `generate.ts` saves
search results, tries, timing, tokens, model, commit and a prompt hash, and can
run `adjustCard`. Add `constraints`, `edits`, `privacy`, `reliability` and
`year-fit`, plus about 20 cases: typical, awkward, edits and privacy pairs.
*Done when* every code grader passes a known good card and fails a known bad
one, and `generate.ts --only __none__` exits before any paid call.

**4. Pilot, then the first paid run.** One case, then about 20. Roughly $2 for
cards plus judging, and up to 20 searches per card.
*Done when* every failure is marked as the curator's, the grader's or a bad
case.

**5. Judges.** Write `note-truth` and `request-fit` with rubrics, reasoning
first and "unknown" allowed. Compare each with labels: tune on half, measure on
the rest. `note-truth` needs search results, so its new labels come from stage
4's cards.
*Done when* missed and wrongly flagged counts are recorded for each judge. The
owner decides whether that is good enough to block a change.

**6. Switch over.** The owner sets goals and gates. Delete the replaced scripts
and `run-validation.sh`. Update the docs and protected files below.
*Done when* no file names a deleted script and the gate passes.

## Things that will break if forgotten

- `util.ts` finds the repo, `server/.env` and `runs/` relative to itself. Moving
  it fails quietly: runs land in the wrong place and keys are not found.
- `--prompts` in `generate.ts` accepts only a file name beside the script.
- `selftest.ts` never loads `generate.ts`, so the gate can't see it break.
- The 21 year-fit checker verdicts exist only in
  `runs/2026-11-22T08-43-36-477Z/fit.json`, and rerunning `fit.ts` there
  overwrites them. Copy them to `graders/human/` first.
- `thresholds.json` uses the keys `aggregate` and `reliability`.
- Search results reach callers through `onSearched`. Confirm it fires for
  cached searches and edits before relying on it.
- Words such as "keys" and "easy" have innocent uses. In the saved jam cards a
  simple word search flags "Keys carry the whole room" (the instrument) and
  "easy for two voices". Keep a person on those flags.

## Files only the owner can change

Prepared as exact edits in stage 6, when the old paths disappear:
`.claude/rules/evals.md`, `.claude/rules/curator.md`,
`.claude/skills/spec/SKILL.md` (it names `evals/prompts.json`) and
`evals/thresholds.json`.

Need the owner's approval in the moment: `CLAUDE.md` and
`scripts/eval-baseline.sh`.

Free to update: `README.md`, both eval playbooks and
`docs/playbooks/change-the-curator-prompt.md`.

Keeping `selftest.ts`, `runs/` and `thresholds.json` where they are means the
gate, `server/package.json`, `.claude/settings.json` and the factory workflows
need no edits.

## Product issues found on the way

Separate from this rebuild; each needs its own decision.

1. **"Vandalist" bug, likely.** The title-track check treats "Vandalist" and the
   album "THE VANDALIST" as different because of "THE". It caused 4 of the last
   6 rejections. Fix in `server/curator.ts`, with a unit test.
2. **Word limits are only requested in the prompt.** Nothing enforces them.
3. **Edits skip the note-facts check.** This was deliberate, until false alarms
   were understood.

## Open questions for the owner

1. Commit the 14 untracked runs to this public repo, or back them up privately?
2. What are the goals for each eval? Not needed before stage 6.
3. How many missed or wrongly flagged notes are acceptable before a judge can
   block a change? The proposals suggested at least 90% caught and at most 10%
   wrongly flagged; that is a suggestion, not a measured number.

## Where everything is

- **Rules:** `docs/playbooks/design-an-eval.md`
- **Visual version of the rules:** https://claude.ai/artifact/TMbkgBFbiHQ8fav793zUXS (private to the owner)
- **Raw research:** `docs/research/evals-2026-12-15/` — its README says how much
  weight each file deserves
- **Why tests and evals are separate:** `docs/decisions/0003-tests-vs-evals-split.md`
