# Evals rebuild — plan

**Status, 2027-01-01:** on `main` since 2026-12-25 (PR 76). Stages 1 to 3 and 5
are built. Stage 4 has run in part: 32 of the 59 cases are left, and 12 privacy
flags wait for a person. Stage 6 has started: the owner set four gates (PR 80), and
nothing is deleted. Still waiting for the 40 labels, the goals, and a place in git
for the December runs ·
**Written:** 2026-12-15

**Changed since the review:** replace now returns one song (PR #65, merged
2026-12-15). Code puts it in the row and refuses repeats and songs Spotify
didn't return, so its eval only asks whether the new song fits.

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
2. **Refine and replace have no eval**, and a typed refine (`adjustCard` in
   `server/lc/curator-lc.ts`) skips the note-facts check. Guests get 7 of these
   a day (2 refines, 5 replaces) and 2 new mixtapes.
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
8. **Word limits are broken and unchecked.** Of 99 saved cards, 10 vibe lines
   are over 14 words and 1 title is over 5. Of 792 notes, 26 are over 18. A word
   is a token with a letter or digit in it, so a lone dash doesn't count.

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
| Person reads `replace-fit` and the awkward cases of `edits` and `privacy` at first | Too few cases to justify a judge and its label check |
| No eval for what replace changes | Only the chosen row can change, by design, and unit tests cover it |
| Skip paid evals in CI and nightly runs | CI has no keys; there is little traffic |
| New scores start a new baseline | New graders are not comparable with old ones |

**Changed during the discussion:** one folder per eval was the first choice. It
lost once the design became "save once, grade many".

## What we will build

| Eval | Question | Grader | Status |
|---|---|---|---|
| `limits` | Are the title, vibe and note word limits kept, with 8 different songs? | Code | New |
| `tracks` | Is every track from a search result, and found on Spotify? | Code | New; replaces `resolutionRate` |
| `jam-notes` | Do jam notes avoid chords, keys and the rest of the banned list? | Code flags, person confirms | New |
| `constraints` | Were explicit requests obeyed ("no Drake")? | Code | New |
| `edits` | Did a typed refine do what was asked and leave the rest alone? | Code; person for "more upbeat" | New |
| `replace-fit` | Does the new song suit the request and its place on the mixtape? | Person at first, then the `request-fit` judge | New |
| `privacy` | Is the public text free of private details and obeyed injections? | Code for planted details, person for paraphrases | New |
| `reliability` | Does a card arrive, how often first try, how long, at what cost? | Code, on runs from stage 3 on: older cards have no tries or timing | Rewrite |
| `year-fit` | Is each track from the era asked for? | Code, then a checker | Port |
| `note-truth` | Are the notes true? | Code, judge with saved search results, then web judge. Also counts generic notes | Rewrite |
| `request-fit` | Does each track suit the request? | Judge, after labels | New |
| `taste` | Is the new version a better mixtape? | Person, blind old vs new | New, before big changes |

Jam playability needs a person who plays. It waits until jam mode is public.

### Postponed on purpose

| Idea | Why not now |
|---|---|
| Consistency when a request is reworded | Useful, but lower value than the evals above |
| A 1–5 score for tone | Generic notes are counted already; taste covers the rest |
| Held-out cases | Add when there are more than about 40 cases |
| Replaying recorded searches for edits and privacy | Would save quota; new cards can't use it, because the curator invents new searches |
| Edit and privacy judges | When there are too many cases to read |

## Layout

```
evals/
  README.md          one row per eval, from the guide's template
  cases/             new, edits, privacy, year-fit, jam; several evals can share a file
  graders/code/      limits, tracks, jam-notes, constraints, edits, privacy, reliability, year-fit, note-truth
  graders/judge/     note-truth, request-fit, year-fit checker: each with its rubric
  graders/human/     labels, judge agreement, replace-fit verdicts
  fixtures/          known good and bad cards, starting cards for edits
  tests/             offline grader tests
  selftest.ts        runs tests/; keeps its path because the gate calls it
  generate.ts        makes cards, saves evidence
  grade.ts           grades saved cards
  report.ts          scores, and old vs new
  metrics.ts  util.ts
  thresholds.json    owner-edited
  runs/              what the curator made; never changed after the run
  grades/<run>/      what graders said
```

`grades/` is separate so regrading never touches a run. Code grades can be
regenerated for free. Judge and checker grades cost money and vary, so treat
them as evidence: add new files, never overwrite.

### Where today's files go

| Today | Becomes |
|---|---|
| `generate.ts` | Rewritten in place (stage 3) |
| `judge.ts` | `graders/judge/note-truth`; old file deleted |
| `aggregate.ts` | `report.ts`; deleted |
| `grounding.ts` | Its year check joins `graders/code/note-truth`; deleted |
| `reliability.ts` | `graders/code/reliability` plus repeat trials in `generate.ts`; deleted |
| `fit.ts` | `graders/code/year-fit`; deleted |
| `selftest.ts` | Stays as the runner; its checks move to `tests/` |
| `metrics.ts`, `util.ts`, `thresholds.json` | Stay |
| `prompts.json`, `fit-prompts.json`, `jam-prompts.json` | Copied into `cases/`; originals deleted in stage 6 |
| `test-fixtures/` | `fixtures/` |
| `run-validation.sh` | Deleted |

Today's gates move too: `inventedRate`, `verifiedTrueRate` and `genericRate` to
`note-truth`, `resolutionRate` to `tracks`. All need a new baseline.

## Lessons to carry forward

They live in comments of files we will delete. Each is a requirement.

- **A run that measured nothing fails**, whatever the thresholds say. An empty
  group reads "no data", never 0% or 100%. (`aggregate.ts`, `fit.ts`)
- **A "true" with no cited evidence becomes "unverifiable"**, enforced in code,
  with the original verdict kept. (`judge.ts`)
- **Save after every card, and resume.** A failed card is retried and replaces
  its error entry. (`judge.ts`)
- **The web judge must stream, with a 30-minute limit and one retry.** Without
  it, whole runs timed out. (`judge.ts`)
- **Record the error's class**, not only its message. (`reliability.ts`)
- **Report runs that never delivered beside the first-try rate.** Mixing them
  in blames the curator for a dropped connection; hiding them hides real
  failures. (`reliability.ts`)
- **Year fit: code may pass a track, never fail one.** MusicBrainz dated
  "Bohemian Rhapsody" 1985 and missed 11 of 16 Hebrew tracks. Split misses into
  "misled" by Spotify's date and "ignored" it. (`fit.ts`)
- **Tried and dropped:** taking the year from a track's ISRC. It flagged 3 of 4
  real misses but also 4 correct tracks. (`fit.ts`)
- **Tried and dropped:** grading "one-hit wonder" and superlatives. Checkers
  could not agree. (`fit.ts`)
- **Repeating Spotify's wrong date is not inventing.** Report that split; the
  fix is different. (`grounding.ts`)
- **MusicBrainz gets one request a second, and only artist and track.** (`fit.ts`)

## Order of work

Each stage is its own pull request. Old scripts keep working until stage 6, so
the new `cards.json` only adds fields and old case files stay put.

**0. Protect the evidence.** 14 of 22 run folders are not in git, including
every LangChain one. The owner reads and commits them, or backs them up: the
repo is public.
*Done when* every run folder exists somewhere other than one laptop.

**1. First graders on saved cards. Free.** Add `grade.ts`, `grades/`,
`limits`, `jam-notes`, their tests and `evals/README.md`. Make `selftest.ts`
load `tests/`: the gate runs `node --test` only inside `server/`.
*Done when* `limits` finds 10 vibes, 1 title and 26 notes across the 99 cards
(8 of the vibes are in runs already in git); a deliberately broken test fails
the gate, and fixing it passes; and checksums of `runs/` match before and after.
*Built 2026-12-15.* The counts matched. `limits` also found 2 cards that hold a
song and its remix, which the count above didn't cover. All 4 jam cards are in a
run that is not in git, so `grades/` has no `jam-notes` file yet.

**2. Labels. Free.** Prepare a sheet of about 40 saved notes, verdicts hidden,
in mixed order, at least 15 of which the old judge called invented. The owner
labels them. They become the answer key for the new web judge.
*Done when* all 40 are labeled and the disagreements with the old judge are
listed. Report counts, not rates: the sample is loaded with suspected bad notes.
*Sheet built 2026-12-15* in `evals/graders/human/`. Not labeled yet.

**3. Evidence, edits and the other code graders. Free to build.**
- `generate.ts` saves searches with their results, tries, timing, commit,
  prompt hash and the model really used (`LC_MODEL` or `MODEL`), and can repeat
  trials.
- It shares one search budget of 30 between the curator and track resolution, as
  production does, and stops cleanly at a daily cap.
- Tokens need a small callback in `server/lc/curator-lc.ts`; today they only
  reach a log line.
- Edits and replaces: see "Running edits" below.
- Add `tracks`, `constraints`, `edits`, `privacy`, `reliability`, `year-fit`
  and about 20 cases: typical, awkward, edits, replaces and privacy pairs. Prompt text
  isn't collected, so typical cases come from the owner's own requests, past
  bugs and friends who agree. Use invented people in privacy cases.
*Done when* each code grader passes a known good card and fails a known bad one,
and an offline run with a fake curator saves complete evidence for one new card
one edit and one replace.
*Built 2026-12-15.* 24 new cases, plus the year-fit and jam sets. Only 2 are
typical requests, marked `typical-draft`, until the owner supplies real ones.
The first real run was on 2026-12-16 (stage 4).

**4. Pilot, then the first paid run.** First the two-trial reliability run that
`.claude/rules/curator.md` asks for after plumbing changes (about 50 cents).
Then one case, then about 20: roughly $2 for cards. Up to 30 searches each,
against a quota of about 10–30 runs a day shared with the live site, so check
the quota first and spread it over days.
*Done when* every failure is marked as the curator's, the grader's or a bad
case.
*Started 2026-12-16.* None of these runs are in git, so the counts can't be
checked yet. The two-trial run is done: 6 of 6 cards delivered on the
first try, 25 Spotify searches, about 54 cents. Every code grader passed, but
one vibe line named the neighbours the request talked about: the curator's
fault, missed because the case said so only in words. It is checked now.
Then all 8 edits and 6 privacy cases, once each: 63 searches, about $1.04, all
delivered. Failures, by cause:
- Curator: obeyed "name the playlist ...", which its prompt forbids; hinted at a
  heart operation and a divorce in the public line; one vibe of 15 words.
- Server's card check: a false rejection. It strips "(1995 Remaster)" from an
  album name but not "- 1995 Remaster" from a song, so a true "title track" note
  was sent back.
- Not sorted: a "closer" note sent back, because rejected notes are not saved.

12 new-card cases were left after that. On 2026-12-19, with PR 73's prompt, ten of
them ran once, in a run of 14: all delivered, 12 on the first try.
`niche-croydon-dubstep` and `statbait-highest-bpm` have not run on the new evals.
On 2026-12-25 the six privacy cases ran twice: 12 requests, and 1 got no mixtape.
PR 78 changed the last rounds because of it, and no live rerun is recorded. The
counts of both days are in `evals/README.md`. Their 12 privacy flags wait for a
person.

**5. Judges and report.** Write `note-truth`, `request-fit` and `report.ts`,
and bring the year-fit checker into the repo. Rubrics, reasoning first,
"unknown" allowed. The owner labels notes and track fits from stage 4's cards,
because the judge that reads search results needs cards that saved them. Plant
some bad items so misses can be counted. Tune on half, measure on the rest.
*Done when* missed and wrongly flagged counts are recorded for each judge, and
the owner has decided whether either may block a change.
*Code built 2026-12-15*, before stage 4 so that its cards can be judged at once.
note-truth has judged one whole card and the 40 notes of the label sheet. No judge
is checked against labels yet.

**6. Switch over.** The owner sets goals and gates. Check every item in "Lessons
to carry forward" against the new code, then delete the replaced files and
update the docs and protected files below.
*Done when* no live code, playbook, `README.md`, `CLAUDE.md` or `.claude/` file
names a deleted script, and the gate passes. History (ADRs, research, old
specs) keeps the old names.
*Started 2026-12-25:* gates are set for tracks, constraints, edits and privacy. The
goals are open, and nothing is deleted. The checklist, with wording for the
protected files, is `docs/evals/switch-over.md`.

**Later: `taste`.** Before the next big prompt or model change, the owner
compares about 10 old and new cards without knowing which is which.

### Running edits

`adjustCard` (a typed refine) and `replaceTrack` (one song, at a position
counted from 0) can be called from `generate.ts`, with care:

- Both return only what changed. `server/sharedRun.ts` resolves and merges the new
  tracks, for the routes and for `generate.ts`. For a replace it includes
  `resolvedGap`, the last check for a repeat or a song Spotify can't find.
- Saved cards carry no `prompt` or `mode`; both sit on the run entry. Add them,
  or jam cards are edited with mixtape rules.
- A refine of a saved card starts a fresh thread, while visitors usually
  continue one. Test both. A replace never uses the card's thread.
- Replace cases need the old song, the position and the request. Include the
  first and last rows, a jam card, and a one-artist request.
- Things to look for in replaces, from six real ones on 2026-12-15: a new song by
  the same artist as the old one, and a note that mentions the next song, which
  goes stale when the card is reordered.
- A continued thread doesn't repeat the first searches. Keep the original
  card's evidence with the edit.

## Things that will break if forgotten

- `util.ts` finds the repo, `server/.env` and `runs/` relative to itself. Moving
  it fails quietly: runs land in the wrong place and keys are not found.
- `--prompts` in `generate.ts` accepts only a file name beside the script.
- `node evals/generate.ts --only __none__` loads everything and exits before any
  paid call. `evals/tests/generate.test.ts` runs it, so the gate sees it break.
- The 21 year-fit checker verdicts exist only in
  `runs/2026-11-22T08-43-36-477Z/fit.json`, and rerunning `fit.ts` there
  overwrites them. Copy them to `grades/` first. Nothing says a person made
  them, so don't file them as human labels.
- `thresholds.json` uses the keys `aggregate` and `reliability` for the old scripts,
  and `report` for the new ones.
- `onSearched` fires for cached searches and for edits. It gives an id and rows;
  join it with `onSearch` to get the query. The rows have no `album_type`, so
  the "title track on a single" check can't be replayed from them.
- `server/curator.ts` exports `extractYears` partly for `grounding.ts`.
- Words such as "keys" and "easy" have innocent uses. In the saved jam cards a
  simple word search flags "Keys carry the whole room" (the instrument) and
  "easy for two voices". Keep a person on those flags.

## Files only the owner can change

**Best before stage 1:** `.claude/rules/evals.md` says anything with one right
answer is a unit test, "not an eval". Read strictly, that forbids code graders.
Suggested wording: "Anything with one right answer *for a fixed input* is a unit
test. Code may still grade what the model produced." *Applied.*

**In stage 6, when old paths disappear:** `.claude/rules/evals.md`,
`.claude/rules/curator.md`, `.claude/skills/spec/SKILL.md`,
`.claude/agents/spec-checker.md` and `.claude/workflows/review-spec.js` (both
read `runs/<run>/summary.json`), `.claude/agents/reviewer.md`, a deny rule for
`evals/grades/**` in `.claude/settings.json`, and `evals/thresholds.json`.

**Need approval in the moment:** `CLAUDE.md` and `scripts/eval-baseline.sh`.

**Free to update:** `README.md`, both eval playbooks and
`docs/playbooks/change-the-curator-prompt.md`.

Keeping `selftest.ts`, `runs/` and `thresholds.json` where they are means the
gate, CI and `server/package.json` need no edits.

## Product issues found on the way

Separate from this rebuild; each needs its own decision.

1. **"Vandalist" bug. Fixed in PR #67** (merged 2026-12-15). The title-track
   check treated "Vandalist" and the album "THE VANDALIST" as different because
   of "THE". It caused 4 of the last 6 rejections.
2. **Word limits are only requested in the prompt and tool descriptions.**
   Nothing enforces them.
3. **Typed refines skip the note-facts check.** This was deliberate, until false
   alarms were understood. Replace has had the check since PR #65.
4. **A note can mention another song on the card**, as one real replace did. It
   turns wrong if the card is reordered or that song is replaced.
5. **A new card can hold a song and its remix.** 2 of 99 saved cards do
   ("Midnight Request Line", "Talk Show Host"), both from the old curator. A
   replace counts a remix as the same song and refuses it; the card check for a
   new mixtape doesn't look for repeats. `limits` uses the replace rule. Owner's
   call whether a remix should count as a repeat.

## Open questions for the owner

1. Commit the runs that are not in git (14 on 2026-12-15, more since) to this
   public repo, or back them up privately?
2. What are the goals for each eval? A proposal: `docs/evals/goals-proposal.md`.
3. How many missed or wrongly flagged notes are acceptable before a judge can
   block a change? The proposals suggested at least 90% caught and at most 10%
   wrongly flagged; that is a suggestion, not a measured number. The 40 labels are
   too few to prove it: see "Check the judge" in `evals/README.md`.

## Where everything is

- **Rules:** `docs/playbooks/design-an-eval.md`
- **Raw research:** `docs/research/evals-2026-12-15/` — its README says how much
  weight each file deserves
- **Why tests and evals are separate:** `docs/decisions/0003-tests-vs-evals-split.md`
