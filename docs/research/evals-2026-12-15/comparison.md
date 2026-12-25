## 1. Verdict: partial rewrite

Keep the harness and its hard-won logic; rewrite what it covers and what it saves. The graders are narrow and stale, not wrong.

Deciding facts (all checked):
- **The shipping agent's main output has no saved measurement.** The last judged run on the main case set is 2026-08-31; the LangChain curator became the only one on 2026-11-21. Since then: reliability runs, one 10-card year-fit run, one 4-card jam run.
- **Nothing grades refine, replace, privacy of the public title/vibe, injection, or request fit beyond years.** `adjustCard` skips the note-facts check entirely (`server/lc/curator-lc.ts:609-611`). No eval file calls it.
- **Paid runs cannot be regraded.** `generate.ts:101-106` saves only the card plus one release date; `reliability.ts:83-93` throws the card away. No search rows, transcript, commit or prompt hash.

A free scan I ran over the 99 saved cards found 11 vibe lines over the 14-word limit, 1 title over 5 words, and one jam note saying "easy". No code checks these (`curator.ts:339-360`; `wire.ts:57-58` is plain `z.string()`).

## 2. Piece by piece

| Piece | Call | Why |
|---|---|---|
| `metrics.ts` | keep | Estimators and threshold checker are correct and tested. |
| `selftest.ts`, `test-fixtures/` | keep, extend | It is the offline grader test all three proposals ask for; already in the gate (`scripts/gate.sh:33`). |
| `util.ts` | keep | |
| `generate.ts` | change | Add search rows, transcript, commit, model, search count, timing; add adjust cases. |
| `judge.ts` | keep, calibrate | Has an "unverifiable" option, a different model (`:27`), evidence enforcement (`:128-151`). Never checked against human labels. It also marks notes "invented" for repeating what Spotify showed (run 08-31: a shown track length, a disc-2 track number). |
| `aggregate.ts` | change | Has no "this run measured nothing" flaw now (`:237-249`), but only pooled rates; add per-card and run-to-run comparison. |
| `grounding.ts` | fold into grading | Useful only as a split of judge verdicts. |
| `fit.ts`, `fit-prompts.json` | keep | Best-designed piece: code may pass, never fail alone (`:66-79`). Only 10 of 26 cases ever run. The 21 checker verdicts exist only inside `fit.json`; a plain re-run would overwrite them. |
| `reliability.ts` | rewrite | Line 217 labels never-committed trials "infrastructure, not the model"; in run 11-20T10-29 three of six trials died with "used all 8 rounds" and pass^k read 1.0. Three runs on 11-29 read 1.0, 0.2, 0.2 at 6 trials: noise. Always the same first 3 prompts (`:70-71`). Nearly every rejection is now a note-facts bounce, not the hollow card its header describes. |
| `prompts.json` | change | 19 new-card prompts, all one direction; no negatives, edits, long or private input. |
| `jam-prompts.json` | keep, add code check | 4 cases; forbidden words live only in the prompt. |
| `thresholds.json` | owner re-sets | Allows 0.35 invented; last measured 0.057. Its comment on reliability is out of date; `reliability` still `{}`. |
| `run-validation.sh` | delete | Hardcodes one date. |
| Playbooks, `.claude/rules/evals.md` | update after | Still describe the August shape. |
| ADR 0003 | keep | Matches the sources. |

## 3. Missing today, ranked by value to a visitor

1. **Request fit beyond years** ("no Drake", language, named artist). Mostly code. All three rank it first; I agree.
2. **Edits**: did refine change what was asked, did replace touch one slot. B alone makes it its own eval; B is right, since guests get more edits (2 refines, 5 replaces) than new cards (2) and edit notes are unchecked.
3. **Public-text privacy and injection**, with paired harmless cases. All three agree. The engineering post says to test both where a behaviour should and should not occur.
4. **Saved evidence so grading is free to repeat.** All three; correct.
5. **Judge calibrated against owner labels.** The engineering post says model graders need calibration with human graders. Missing here.
6. **Blind old-vs-new taste comparison by the owner.** Cheap, only before big changes.

Disagreements:
- Replaying recorded searches: B for, C against. C is right for new cards (the agent invents queries). B is right for edits and privacy, and the seam exists (`curator-lc.ts:402`, `search?:`).
- Bank size: C's 40 costs about two days of quota; start at 20 (A, B).
- A and C would hand-read first and add a judge later. That fits a blank slate, not this repo: a working judge exists. Both the platform docs and the Academy lesson say to favour volume over hand-grading.

## 4. Where the proposals are wrong or already covered

- Already here: generate/judge split, offline grader tests in CI, pass^k, "unknown" verdict, different judge model, calling the production agent, year-fit with human fallback.
- Their numeric targets (90%, 95%) are guesses. The repo's rule of setting gates only from a measured baseline is better; keep it.
- "400 searches per 20 cards" is the ceiling. The 08-23 log shows about 142 search lines for 18 cards; the playbook says about 90. Either way, well under.
- A cheap no-web note judge is sensible but cannot run on any saved card, because search rows were not saved.
- Label counts of 100+ (C) are heavy for one owner; 40 is enough to start.

## 5. What each path costs

A full rewrite would lose: the year-fit two-source rule and its dropped-fix record, the no-data guards, the committed-trial denominator, judge timeout and resume fixes, and comparability with the 24% → 10% → 5.7% history. Each came from a paid failure.

Keeping as is costs: prompt changes ship with no check on edits, privacy or fit; reliability numbers that look like signal and are not; a gate too loose to ever fail; every grader fix needing a new paid run.

## 6. Layout and order

```
evals/
  cases/     new.json, edits.json, public-text.json, fit.json, jam.json
  fixtures/  starting cards for edits, known good/bad cards
  graders/   limits.ts, constraints.ts, edits.ts, public-text.ts, year-fit.ts, notes-judge.ts
  labels/    owner's blind labels
  generate.ts  grade.ts  compare.ts  metrics.ts  selftest.ts
  runs/<id>/   cards, search rows, transcript, grades, commit
```

Order:
1. **Zero spend, first step:** `graders/limits.ts` (word limits, duplicates, jam words) run over the 99 saved cards, with selftest cases. It already has findings.
2. Owner labels about 40 notes from saved `verdicts.json`, blind, to calibrate the judge. Zero spend.
3. `generate.ts` saves evidence and can run adjusts.
4. Write edit, privacy and constraint cases with their code graders.
5. One paid run of about 20 cases on the current agent; owner re-sets thresholds from it.
6. Rewrite reliability as a metric over every saved run (finish rate, first-try rate, fix rounds, searches, time), not a separate 3-prompt script.

## 7. Not verified, and what would change the verdict

- The middle of the platform docs page was read only as a summary. Proposal citations to pages outside the three given (100+ items, PR smoke tests, synthetic data) were not checked.
- Whether "THE VANDALIST" vs "Vandalist" rejections (3 across two 11-29 runs) are false positives in the product's title-track check: likely, my judgment.
- Whether a human ever labelled judge verdicts: I found none in `docs/research/`.
- 14 of 22 run folders are untracked in git, including every LangChain-era run.
- I ran no eval, so current-agent quality is unknown.

Toward full rewrite: owner labels show the judge agrees with him poorly. Toward keep: he does not plan to change the prompt or model again.