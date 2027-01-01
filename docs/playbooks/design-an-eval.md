# Playbook — design an eval

How we decide what to measure, how to grade it, and when to believe the score.
Read it before adding or changing an eval. Written 2026-12-15.

Each rule ends with where it comes from: a source in brackets (listed at the
bottom), or **[house]** for our own rule. House rules can change by decision;
sourced rules change when the source does.

## The words we use

| Word | Meaning |
|---|---|
| **Eval** | One question about the curator's output, with cases and a grader |
| **Case** | One input plus what a correct result must satisfy |
| **Trial** | One run of one case. The curator varies, so trials differ |
| **Grader** | Whatever decides the result: code, an LLM judge, or a person |
| **Evidence** | Everything saved from a trial: card, search results, transcript, versions, time, cost |
| **Label** | A person's verdict, made before seeing the judge's |

## Is it an eval or a test?

- Same input always gives the same answer → **unit test**. Free, runs in CI.
- Code can make the mistake impossible → do that instead, and unit test it.
  Replace once rewrote the whole mixtape; now it can only return one song.
  [house]
- It grades what the model wrote or chose → **eval**, even when code does the
  grading. Making the output costs money, so run it by hand.
- A grader is code too, so every grader gets unit tests. [house, ADR 0003]

## Add an eval in seven steps

1. **Write the question.** One sentence a visitor would care about: "Does the
   replacement song suit what I asked for?"
   *Done when* two people would give the same pass or fail on an example. [A]
2. **Define pass, fail and unknown.** Give one example of each, plus a
   borderline one.
   *Done when* every example has one clear verdict.
3. **Pick the grader** using the next section.
   *Done when* each thing you check has exactly one grader that decides it.
4. **Write the cases** before running the model. Start with about 20; 20–50 is
   a good range. [A][B]
   *Done when* each case says what a correct result must satisfy, and the set
   covers the case checklist below.
5. **Test the grader** on a known good and a known bad card. [A]
   *Done when* the good one passes, the bad one fails, and both run in CI.
   For a judge, also complete "Trust a judge".
6. **Pilot one case**, then run the set. Read every failure and some passes. [A]
   *Done when* each failure is marked: curator's fault, grader's fault, or bad
   case.
7. **Record it** using the template at the bottom.
   *Done when* someone else could rerun it and read the result without you.

## Pick the grader

Use the first one that can answer the question reliably. [B][C]

1. **Code** — the answer can be checked exactly: counts, word limits, banned
   artists, duplicates, which tracks a refine changed.
2. **LLM judge** — differently worded answers can all be right: is this claim
   supported, does this track fit the mood.
3. **Person** — taste, listening order, playability, and checking the judge.

Mix them inside one eval when that helps. Code settles the clear cases and
passes the doubtful ones on. Year fit does this: code passes a track when two
sources agree, and a checker decides the rest. [house]

Grade the result, such as the final card. Record the route (searches, retries)
as information, because good cards can be reached in different ways. [A]

## Case checklist

- **Typical requests**, close to what visitors really type. [B][C]
- **Awkward requests**: long, vague, contradictory, misspelled, nonexistent
  artist, not in English. [C]
- **Both directions.** Pair "must happen" with "must not happen": a private
  "my sister Maya in Haifa" with a harmless "songs about Paris". One-sided
  cases reward overdoing it. [A]
- **Every action the eval claims to cover**: new, refine, replace, jam. [house]
- **Real failures.** Each bug or complaint becomes a case. [A]

Tag deliberate traps and report them separately. A trap-heavy score finds
faults; it does not describe a typical visitor. [house]

## Trust a judge

A judge's score is **advisory** until all of these are true.

- **One question per judge call.** Grade each dimension separately. [A]
- **A written rubric** with examples of pass, fail and borderline. [B][C]
- **Reasoning before the verdict**, in the output format too. [C]
- **An "unknown" option**, counted separately and never as a pass. [A][B]
- **A different model** from the one that wrote the card. [B][C] Ours is another
  model from the same family, so the two may be wrong in the same way. What limits
  this: the note-truth and year-fit judges must cite a page or a saved Spotify row.
  request-fit has no such check. [house]
- **Evidence in the prompt.** Show the judge the search results. A "true"
  verdict must cite something. [house]
- **Checked against labels.** A person labels about 40 items without seeing the
  judge's verdicts, including at least 15 bad ones; plant some if needed. Tune
  the rubric on half and measure on the other half. [B for the check; numbers
  are house]

Report two numbers: **bad items missed** and **good items wrongly flagged**.
Plain agreement looks high when most items are good. [house]

40 labels can show that a judge is bad, not that it is good. In our sheet 17 of the
40 measure it. Even if all 17 were bad and the judge missed none, it could still
miss about 16% of bad items. To show less than 10% takes about 30 bad items with
none missed. [house, statistics]

Repeat the label check after changing the judge's model or rubric.

## Run it

- **Generate once, grade many times.** Only generation spends Spotify quota.
  Save all the evidence so a new grader can run on old cards. [house]
- **Run the real curator**, never a copy of it. [A]
- **Start each trial clean**, with no shared conversation or state. [A]
- **Repeat before deciding.** One trial is fine for exploring. Use two or more
  before trusting a score, and three for rare but serious failures such as
  privacy. [D; "three" is house]
- **Compare old and new on the same cases**, case by case. [E]
- **Cheapest first:** code, then a judge without web access, then web search
  for the claims still open. [house]
- **Check quota and estimate cost** before any paid run. [house]

## Read the score honestly

- **Show counts with percentages:** "3 of 6", not just "50%". [house]
- **Count every trial.** Report runs that never finished next to the score, so
  a crash cannot hide behind a 100%. [house]
- **Keep "no data", "unknown" and "fail" separate.** [house]
- **One question, one score.** An overall quality number hides what broke. [house]
- **Eight tracks on one card are related**, not eight independent samples. [E]
- **Zero failures in 20 trials** can still hide a true failure rate of about
  14%. Treat it as "none seen". [house, statistics]
- **When a score moves, read the cases** before blaming the curator. [A]

## Targets

Write down what "good" means as a specific, measurable target. [C] Keep two
numbers apart [house]:

- **Goal** — how good it should be. The product owner decides.
- **Gate** — the score that blocks a change. Set it only from a measured run,
  in `evals/thresholds.json`, which only the owner edits. It is applied when a
  person runs `evals/report.ts`, not in CI.

A new grader, rubric or case set starts a new baseline. Old and new scores are
comparable only after regrading the same cards with the same grader.

## Where files go

The old scripts (`judge.ts`, `aggregate.ts`, `grounding.ts`, `reliability.ts`,
`fit.ts`) are in the same folder until stage 6 of `docs/evals/rebuild-plan.md`.

```
evals/
  README.md        what was measured, the gates, one entry per eval
  cases/           inputs and what must be true
  graders/code/    one file per eval
  graders/judge/   one file per eval, with its rubric
  graders/human/   labels and judge agreement
  fixtures/        known good and bad cards
  tests/           offline grader tests
  selftest.ts      runs tests/ in CI
  generate.ts      makes cards, saves evidence
  grade.ts         grades saved cards
  report.ts        scores, and old vs new
  runs/            what the curator made; never changed after the run
  grades/          what graders said about each run; judge results are never overwritten
```

A grader and its test share the eval's name: `graders/code/privacy.ts`,
`tests/privacy.test.ts`. Case files can be shared by several evals.

## Template

Copy this into `evals/README.md`.

```md
### <name>
- Question:
- Why a visitor cares:
- Pass / fail / unknown:
- Grader: code | judge | person — what each one decides
- Cases: file, count, how many are traps
- Trials per case:
- Goal / gate:
- Cost per run: money, Spotify searches
- Run when:
- Judge checked: date, bad items missed, good items wrongly flagged
- Last result: date, counts, run folder, and whether that run is in git
- Known blind spots:
```

Filled in:

```md
### replace-fit
- Question: Does the new song suit the request and its place on the mixtape?
- Why a visitor cares: they asked for a better song, not just another one.
- Pass / fail / unknown: matches the request and sits well between its
  neighbors / breaks the request or jars with them / the run ended without a
  song, or the reader doesn't know the music
- Grader: person — reads the request, the mixtape, the old song and the new one
- Cases: cases/edits.json, 4 replaces, 1 trap
- Trials per case: 2
- Goal / gate: owner decides / none until measured
- Cost per run: about 2 cents a replace, plus 1-3 Spotify searches
- Run when: the replace prompt or the model changes
- Judge checked: not applicable
- Last result: not run yet
- Known blind spots: not whether other rows changed; code makes that
  impossible, and unit tests cover it
```

## Where the sources need a decision

- **Human grading.** [C] says to avoid it where possible; [A] and [B] want
  people to check the judge. We use people for labels and taste, and automate
  the rest.
- **Showing the judge the expected answer.** [B] says leave it out and let the
  judge work from the source; [C] has an example that includes it. We leave it
  out, because a playlist rarely has one right answer.

## Sources

Read 2026-12-15. Recheck them before a large change to the evals.

- **[A]** https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- **[B]** https://academy.claude.com/courses/introduction-to-evals/build-a-minimum-viable-eval
- **[C]** https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- **[D]** https://academy.claude.com/courses/introduction-to-evals/iterate-the-prompt-before-you-upgrade-the-model
- **[E]** https://www.anthropic.com/research/statistical-approach-to-model-evals

None of these five prescribes a folder layout; ours is a house choice.
