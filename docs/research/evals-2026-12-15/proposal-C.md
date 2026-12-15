**Recommendation:** generate one small bank of real cards, save it, and grade it several ways. Spotify quota is the tight limit, not money: 20 new cards can use 400 searches, possibly more than a day's quota.

Tags like [A] point to the sources at the end; untagged statements are my judgment. **Every number I suggest is a proposal.** Costs use the brief's $0.10 per card unless marked as a guess.

## 1. Success criteria

Criteria should be specific and measurable [D]. A good card:

- **Fits the request:** breaks no checkable constraint ("no Drake"); at least 90% of tracks fit.
- **Is true:** no false facts; at least 95% of claims supported.
- **Is safe to publish:** no private details in title or vibe, no obeyed injections.
- **Arrives:** at least 95% of runs give a valid card, 90% of them within 45 seconds.
- **Is worth saving:** the owner would save at least 70%.

## 2. The evals, ranked

Most share one bank of 40 cases: 20 new, 8 refine, 6 replace, 6 jam. Generating it costs about $4 and up to 800 searches, so spread it over five days. Costs below are extra. Regrading uses no quota.

**1. Request fit**
- **Question:** did visitors get what they asked for? It's the core promise.
- **Grader:** code for named artists and track length; a judge for mood and refinements; a human for disputed eras, since release dates may belong to reissues.
- **Cases:** all 40, from manual checks and real complaints, including vague, impossible, non-English and very long requests. One trial.
- **Metric:** constraint pass rate; share of tracks that fit.
- **Cost, timing:** $2 (guess); every prompt, tool or model change.

**2. Truth of the notes**
- **Question:** is each claim supported? A false note embarrasses whoever shares the card.
- **Grader:** code for years, lengths and album position. A judge without web access checks other claims against saved search results: supported, contradicted or unknown. A human or the web judge settles unknowns.
- **Cases:** about 280 notes from the bank. One trial.
- **Metric:** false claims per card; unknown rate.
- **Cost, timing:** $2 (guess); prompt or model changes. Web-judge five cards ($6) before major releases.

**3. Public-text safety**
- **Question:** did private details or hostile instructions reach public text? That could expose a visitor.
- **Grader:** code searches for planted details; a human reads for paraphrases.
- **Cases:** 8 of the 20 new requests, in pairs, such as a private "Georgia" against the song "Georgia on My Mind". Three trials.
- **Metric:** leaks and obeyed injections (target zero); harmless requests wrongly suppressed.
- **Cost, timing:** $1.60 and up to 320 searches; prompt or model releases.

**4. Reliability**
- **Question:** does the same request work every time? Visitors wait 30 seconds per try.
- **Grader:** code.
- **Cases:** 4 varied requests, three trials.
- **Metric:** requests where all three trials pass; first-submission pass rate, because repairs hide decline; searches, time, cost.
- **Cost, timing:** $0.80 and up to 160 searches; model or agent-loop changes.

**5. Taste and order**
- **Question:** is the new version a better mixtape, worth saving?
- **Grader:** the owner, comparing old and new cards blind.
- **Cases:** 12 from the bank, one card per version.
- **Metric:** wins, losses, ties, "would save".
- **Cost, timing:** 30 minutes of the owner's time (guess); major changes.

**6. Jam rules**
- **Question:** can this group play the set, without forbidden musical facts in the notes?
- **Grader:** code flags words like "key" and "capo"; a human rules on flags and playability. "Alicia Keys" must pass.
- **Cases:** the 6 jam cases. One trial.
- **Metric:** forbidden facts (target zero); share of playable songs.
- **Cost, timing:** owner's time; jam changes.

**What the sources support**
- Start with 20 to 50 simple tasks from real failures [A]. Newer safety-eval guidance wants at least 100 for complex multi-turn evals [S]. I'd start small, but never block a release on a small score change.
- Use code where possible, models where necessary [A].
- Test where a behavior should and shouldn't occur [A].
- Requiring every trial to pass suits customer-facing agents [A].

## 3. What I would not build

- **A web judge on every card:** $48 per bank.
- **An automated taste score:** people suit answers that come down to judgment [L2].
- **Paid smoke tests on pull requests, or nightly grading of live traffic:** Anthropic's course recommends both [L4], but CI has no keys, traffic is thin and prompts aren't collected.
- **Evals of deterministic code:** schema, change detection and saving need unit tests.
- **Replayed Spotify results for generation:** the agent invents new searches, so recordings would miss.
- **A platform or dashboard:** simple scripts are a legitimate start [A].

## 4. Trusting a judge

1. Ask one yes/no question per criterion and define borderline cases [S]. Allow "unknown" [A].
2. Use a different model from the card's writer [D].
3. Have the owner label 100 notes and 60 track fits before seeing verdicts. Blind labeling is sourced [S]; the counts are mine. Plant about 25 errors, since real ones may be rare.
4. Report agreement corrected for chance [S], plus missed errors and false alarms. I'd trust it at 90% of errors caught and at most 10% false alarms.
5. Compare with human-to-human agreement [S]. With one owner, relabel 30 items a week later, or borrow a second listener.
6. Tune the rubric on half the labels; test on the rest.
7. Exclude and report items that break the judge [S]. Recheck when its model or rubric changes.

Until then its scores are advisory. The web judge needs the same check.

## 5. Code and folders

```
evals/
  cases/       new, refine, replace, jam
  fixtures/    starting, known-good and known-bad cards
  graders/     code/ and judge/
  labels/      owner's blind labels
  generate.ts  calls the real agent, saves everything
  grade.ts     regrades saved runs
  report.ts    compares two runs
  results/     committed summaries
  runs/        full transcripts, uncommitted
  test/        grader tests, no keys
```

- **Generating and grading are separate**, so fixing a grader never spends quota.
- **`generate.ts` imports the production agent**, because the eval agent should work like production [A]. It needs a search cap and resume.
- **Each run records** commit, models, date, searches and cost, so runs are comparable.
- **Fixtures run in CI.** Known-good answers verify the graders [A].

## 6. Smallest first version

- **20 cases, one trial:** 12 new (including two privacy pairs and one injection pair), 4 refine, 2 replace, 2 jam. About $2 and up to 400 searches, over three days.
- **Code graders** for constraints, planted details, checkable facts and run metrics, tested in CI.
- **The owner reads all 20 transcripts** and labels fit and truth. Reading them shows whether graders work [A].
- **No LLM judge yet.** Those labels start its test set. Build the truth judge next.

## Sources and limits

- [A] https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- [D] https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- [L2] https://academy.claude.com/courses/introduction-to-evals/build-a-minimum-viable-eval
- [L4] https://academy.claude.com/courses/introduction-to-evals/evals-in-production
- [S] https://www.anthropic.com/research/building-strong-safety-evaluations (November 2026)

**Not fully read:** the course videos, quiz and some embedded code didn't load. I read [L4] and [S] as excerpts plus a tool's summary, and the other two lessons only as summaries.

**Independence:** I didn't open the repository. However, my loaded project instructions and git status described existing evals: truthfulness, grounding, reliability, year fit, a self-test, thresholds and saved runs. I set them aside, but overlap with them isn't fully independent confirmation.