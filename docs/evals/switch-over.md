# Stage 6 — switch-over checklist

**Status, 2027-01-01:** started. Four gates are set, and the lines marked
"Applied" are done. Nothing has been deleted. · **Plan:** `rebuild-plan.md`

## Before anything is deleted

- [ ] The 40 notes are labeled, and the note-truth judge was checked against them
- [ ] A small second sheet is labeled too, without seeing any verdict, from cards
      that saved their searches. The 40 notes come from cards that didn't, so they
      can't show whether the judge is right to trust a saved Spotify row. Needed
      before this judge may block anything
- [ ] The first paid run is done (stage 4) and every failure was sorted. The run of
      2026-12-25 is not written up yet
- [x] The owner said which evals may block a change: tracks, constraints, edits and
      privacy, 2026-12-25. reliability waits for a live rerun of PR 78
- [ ] The owner set the goals (`goals-proposal.md`)
- [ ] Every saved run exists somewhere other than one laptop (stage 0)

Until then the old scripts are the only judge with a measured baseline.

## Choices made while building, for the owner to confirm

Little is measured yet, so each is still cheap to change.

| Choice | Where | Why it needs a look |
|---|---|---|
| "70s harmonies", misspelled, passes with 6 of 8 songs from 1965 to 1979 | `cases/new.json` | The numbers were picked, not measured |
| "Quiet lullaby that makes a stadium jump" needs 2 hushed and 2 huge songs | `cases/new.json` | Same |
| "Cool jazz *recorded* in the 1950s" is graded on the first *release* | `cases/year-fit.json` | Spotify and MusicBrainz give release dates. A 1959 session out in 1960 fits the request and fails the case |
| A year verdict without a source counts as unsure, a person's too | `graders/code/year-fit.ts` | The 21 old checker verdicts all have one |
| A fact the judge calls wrong without a source counts as unknown, even when a saved Spotify row contradicts it | `graders/judge/note-truth.ts` | A real invention can hide there. `report.ts` counts these facts |
| `grade.ts` with no run named skips runs that are not in git | `grade.ts` | It writes into this public repo |
| `generate.ts` refuses to run without Spotify | `generate.ts` | It used to make cards from memory, for grading notes only |
| A card made again for an edit, when that fails, counts as a failed new card | `generate-lib.ts` | It is a real failure, but shows up under "new" |
| A song and its remix count as a repeat | `graders/code/limits.ts` | Replace already refuses it; a new card doesn't |
| Only 2 typical cases, marked `typical-draft` | `cases/new.json` | They should come from real requests |
| "Velvet Ostrich Parade" is a made-up artist | `cases/new.json` | Check Spotify still has none, before the first run |

## Lessons, and where the new code keeps them

Tick a line after reading the code and its test, not from this table.

| Lesson | Kept in |
|---|---|
| A run that measured nothing fails; empty reads "no data" | `grade.ts`, `report.ts` |
| A "true" without evidence is not a pass, nor a "wrong" a failure; the original verdict is kept | `graders/judge/note-truth.ts`, `graders/code/year-fit.ts` |
| Save after every card, and resume | `generate-lib.ts`, `graders/judge/run.ts` |
| The web judge streams, 30-minute limit, one retry | `graders/judge/ask.ts` |
| Record the error's class | `generate-lib.ts`, `graders/judge/run.ts` |
| Runs never delivered sit beside the first-try rate | `graders/code/reliability.ts`, `report.ts` |
| Year fit: code passes a track, never fails one; "misled" apart from "ignored" | `graders/code/year-fit.ts` |
| Tried and dropped: the ISRC year; superlative cases | comment in `graders/code/year-fit.ts` |
| Repeating Spotify's wrong date is not inventing | `graders/code/note-truth.ts`, `graders/judge/note-truth.ts` |
| MusicBrainz: one request a second, only artist and track | `graders/code/year-fit-lookup.ts` |

## Delete

- [ ] `evals/judge.ts`, `aggregate.ts`, `grounding.ts`, `reliability.ts`, `fit.ts`
- [ ] `evals/run-validation.sh`
- [ ] `evals/prompts.json`, `fit-prompts.json`, `jam-prompts.json`. First decide
      whether the 14 of 19 in `prompts.json` that are not in `cases/new.json`
      should join it. `generate.ts` still defaults to that file, so it needs a new default
- [ ] `evals/test-fixtures/`, after the checks in `selftest.ts` that use it move
      to `tests/`. Keep the file `selftest.ts`: the gate calls it
- [ ] In `server/test/noteGrounding.test.ts`, the comment that names
      `evals/grounding.ts`. Keep the `extractYears` export:
      `graders/code/note-truth.ts` uses it

The 21 year-fit checker verdicts exist only in one saved `fit.json`. Convert
them into `grades/` before `fit.ts` goes.

## Wording for the files only the owner can edit

`.claude/rules/evals.md`
- "Anything with one right answer is a unit test, not an eval" → "Anything with
  one right answer *for a fixed input* is a unit test. Code may still grade what
  the model produced". **Applied**
- "in `aggregate.ts` (`8e0a94a`)" → "in `grade.ts` and `report.ts`". Until the old
  scripts go: "in `aggregate.ts`, `grade.ts` and `report.ts`"
- "Cases are `prompts.json` entries `{id, category, prompt}`" → "Cases are in
  `cases/*.json`; `graders/types.ts` has the fields". **Applied**, beside a line for
  the old file
- Add: "`grades/` holds what graders said. Code grades can be rebuilt for free;
  judge grades cost money, so never overwrite them". **Applied**
- The measured baseline belongs to the old judge. Replace it when there is a new one

`.claude/rules/curator.md`
- "`REQUEST_SEARCH_BUDGET` in `index.ts`" → "in `sharedRun.ts`". **Applied**
- "`node evals/reliability.ts --trials 2`" → "`node evals/generate.ts --cases new
  --limit 3 --trials 2`, then `grade.ts`". **Applied**
- "judge ≈ $1.18/card …" → the size and cost in `change-the-curator-prompt.md`: 58
  cards, about $4.60, over more than one day

`.claude/skills/spec/SKILL.md` line 21
- "or `evals/prompts.json`" → "or `evals/cases/`"

`.claude/agents/spec-checker.md` and `.claude/workflows/review-spec.js`
- "`evals/runs/<run>/summary.json`" → "`evals/grades/<run>/`". Old runs keep
  their `summary.json`
- `review-spec.js`: "`verdicts.json`" → "the judge files in `evals/grades/<run>/`"

`.claude/agents/reviewer.md`
- "or `evals/selftest.ts`" → "or `evals/tests/`"

`.claude/settings.json`
- Deny edits to judge grades and labels. Decide the exact rule then: `grade.ts`
  must still be able to rewrite code grades

`evals/thresholds.json`
- Gates the owner chooses go under a new key, `report`. The old keys are read only by the
  old scripts. **Applied**
- After a live rerun of PR 78, add a gate on `reliability.code.neverDelivered`. It
  counts lost mixtapes only. `reliability.code.fail` also counts a card that was
  rejected once and then fixed

## Needs approval in the moment

- [x] `CLAUDE.md`: the `evals/` entry, and `sharedRun.ts` in the server map
- [ ] `CLAUDE.md`: it says only the old scripts read `thresholds.json`, but
      `report.ts` reads its `report` key. Add `evals/cases/*.json` to the line about
      adding a case
- [ ] `scripts/eval-baseline.sh`: delete it, or call the new commands

## Free to update

- [x] `README.md`, `docs/playbooks/add-an-eval-case.md`,
      `docs/playbooks/change-the-curator-prompt.md`, `docs/playbooks/design-an-eval.md`.
      Two playbooks have a part called "Until stage 6", and `README.md` links to
      `evals/reliability.ts`: change those when the scripts go
- [x] The layout note in `design-an-eval.md`
- [ ] The artifact made from `design-an-eval.md`

## Done when

`git grep` finds no deleted script in live code, playbooks, `README.md`,
`CLAUDE.md` or `.claude/`, and `npm run gate` passes. ADRs, research, old specs
and `docs/factory/runs/` keep the old names.
