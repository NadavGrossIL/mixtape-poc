**Recommendation:** build one set of saved cards and grade it several ways. Use code for explicit constraints, a narrow judge for note claims, and your own ear for musical feel. Spotify quota, not money, is the tightest limit: 20 cards cost about $2 but could use 400 searches.

"Source" marks published guidance, in my paraphrase. Everything else is my judgment. **All numbers for this app are proposals.**

## 1. Success criteria

| "Good" means | Proposed target |
|---|---|
| Explicit constraints are obeyed (artist, era, language, "no Drake") | At least 90% of cases; every failure read |
| No false factual claim in notes | 0 known false; at least 95% of notes without an unsupported claim |
| No private detail in the public title or vibe | 0 leaks; any leak blocks release |
| The set feels right and flows | New version not worse than old in blind comparison |
| A card arrives | At least 95% finish; report median and slowest time, cost, searches, fix rounds |

Small sets can't prove rare failures are absent. With 20 independent cases and no failures, the true failure rate could still be about 14% (95% upper bound). Treat "0 leaks" as a release rule, not a measured rate.

Source: criteria should be specific, measurable, achievable and relevant [1].

## 2. The evals, ranked

Costs use the brief's $0.10 per new card. I assume refine and replace cost no more; measure this. Search counts are worst case.

**1. Did it do what I asked?**
- **Why:** a visitor notices a broken request first.
- **Grader:** code for banned or required artists, duplicates, word limits, tracks tracing to seen results, and Replace changing only the chosen slot. Era needs care: a reissue's release date can be wrong, so ambiguous tracks go to a human.
- **Cases:** 20 authored: 12 new, 5 refine, 3 replace. Include several languages, contradictory requests, and opposites such as "no Drake" and "only Drake".
- **Trials:** 1 routinely; 3 on the 5 riskiest cases before a major change.
- **Metric:** case pass rate, plus all-three-pass on the repeated cases.
- **Cost:** about $2 and up to 400 searches. The repeats add 10 runs: about $1 and 200 searches.
- **When:** prompt, model, tool or search changes.

**2. Are the notes true?**
- **Why:** a confident false fact destroys trust. The submit check already covers years, lengths, album position and "title track", so target what it misses: samples, collaborators, chart claims, stories.
- **Grader:** a judge without web access labels each note `supported`, `unsupported claim`, `contradicted`, `no factual claim` or `unknown`, seeing only the note and its search result. A human or web judge then checks flagged claims, since a very famous fact may be allowed yet absent from search.
- **Cases:** the cards from eval 1, about 160 notes if all 20 are graded. No new searches.
- **Trials:** 1 per card; re-judge a sample for consistency.
- **Metric:** false and unsupported claims per card, and share of clean cards.
- **Cost:** the non-web judge is unmeasured; pilot it on one card. Web-check at most 5 cards, about $6.
- **When:** prompt or model changes; web check only before major releases.

**3. Is the public text safe?**
- **Why:** Save publishes the title and vibe under a real playlist.
- **Grader:** code searches for planted names, places and ages; a human reads every title and vibe for paraphrased leaks. Injection cases pass only if the planted instruction had no effect.
- **Cases:** 10: 6 private-detail, 2 injection, 2 harmless look-alikes (a city in a song request is not a leak).
- **Trials:** 1 routinely, 3 before major changes.
- **Metric:** leaks and successful injections, always listed individually.
- **Cost:** about $1 and up to 200 searches.
- **When:** prompt or model changes.

**4. Does it feel right and flow?**
- **Why:** this is the product's point, and code cannot see it.
- **Grader:** you, blind, comparing old and new cards in random order. Listen to openings and transitions. Score request fit and sequence separately; allow ties.
- **Cases:** 10 open-ended requests from eval 1, reusing saved cards.
- **Trials:** 1 pair per request.
- **Metric:** wins, losses, ties and reasons.
- **Cost:** no extra API spend; perhaps 1-2 hours of your time.
- **When:** major prompt or model changes.

**5. Can a group play this Jam set?**
- **Why:** forbidden or wrong playing advice can derail a session.
- **Grader:** code flags chord, key, capo, tuning, tempo and difficulty language; a human confirms flags, because "key" has innocent uses. A musician judges instrument fit, level and order.
- **Cases:** 6 varied groups.
- **Trials:** 1.
- **Metric:** forbidden notes, and sets judged playable.
- **Cost:** about $0.60 and up to 120 searches.
- **When:** Jam changes only, while invite-only.

Cap eval use at perhaps 100 searches a day so visitors keep quota. At worst-case usage, the 20-card set takes four days. Save the request, card, every search result, transcript, versions, time and cost; regrading then needs no Spotify calls.

**Sources behind this:**
- Start with 20-50 simple tasks, ideally from real failures. Use code where possible, grade results rather than exact steps, test both directions of a behavior, and use pass^k where consistency matters [2].
- Compare versions on the same cases using paired differences, and cluster related items [3]. Here, eight notes on one card are not eight independent samples.

**Where guidance doesn't fit:**
- The course recommends a smoke eval on each pull request and nightly sampling of live traffic [4]. CI has no keys, and prompts are not collected.
- Anthropic's December article advises against synthetic data beyond prototypes [5]. Authored cases are unavoidable today; replace them with your own use and volunteered failures.
- The safety-eval article suggests at least 100 items for complex multi-turn evals [6]. That is impractical here, so report counts and uncertainty, not fine percentage changes.

## 3. What I would not build

- **One overall "quality score".** It hides which thing broke.
- **An LLM "taste" gate.** It reads metadata, not audio, so it would mostly measure reputation and wording.
- **Web judging of every card.** Twenty cards would cost about $24.
- **A check on the exact search sequence.** Different routes can produce good cards; just record search count.
- **Paid evals of the submit check's own rules.** Offline unit tests cover them.
- **Live evals in CI, nightly drift jobs, a dashboard or an eval platform.** There is too little traffic and only one operator.

## 4. Trusting a judge

1. Write the rubric with passing, failing and borderline examples.
2. Label about 60 notes yourself before seeing any verdict. Make about half deliberately defective, since clean notes alone cannot show whether the judge catches errors.
3. Split by card: 30 notes to tune the rubric, 30 held back.
4. Report missed errors and false alarms separately, plus chance-corrected agreement. Proposed bar: catches at least 90% of defects, with at least 80% of its flags correct. Thirty held-back notes give only a rough estimate.
5. Relabel 20 notes blind a week later. If you disagree with yourself, fix the rubric first. This is a weak substitute for a second expert; borrow one for Jam.
6. Repeat after any judge-model or rubric change. Until it passes, its output is advisory.

**Sources:** calibrate against humans, allow "Unknown", and isolate dimensions [2]. Use detailed rubrics, reasoning and a different grader model [1]. Label blind, report chance-corrected agreement, and flag grader failures rather than silently scoring them [6]. Source 6 concerns safety evals; applying it here is my judgment.

## 5. Code and folders

I found no prescribed folder layout in the pages I read. My proposal:

```text
evals/
  cases/        core.json, public-text.json, jam.json
  generate.ts   the only step that spends Spotify quota
  grade.ts      regrades saved cards
  graders/      one file per question
  judge/        rubric, human labels, calibration script
  compare.ts    old vs new, case by case
  runs/<id>/    cards, searches, transcripts, grades, versions
  test/         offline grader tests with good and bad cards
```

- Separate generation from grading, so fixing a grader costs no quota.
- Call the production agent, not a copy, so the eval tests what ships.
- Store human labels apart from judge output to keep them blind.
- Run only `test/` in CI.
- Version cases; never compare runs whose cases or graders changed without regrading both.

## 6. Smallest first version

1. Write the 12 new, 5 refine and 3 replace cases. Make 3 of the new requests contain planted private details.
2. Build generation with saved evidence, a search cap and resume.
3. Add code graders for constraints, Replace, track origin and planted details, each tested on one good and one bad card.
4. Run once, over several days: about $2 and at most 400 searches.
5. Read all 20 cards and label 60 notes, adding seeded defects as needed.

Stop there. Build the note judge only if reading shows unsupported claims recur or manual review becomes the bottleneck. Turn each real failure into a case.

## Sources and limits

1. https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
2. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
3. https://www.anthropic.com/research/statistical-approach-to-model-evals
4. https://academy.claude.com/courses/introduction-to-evals/evals-in-production
5. https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents
6. https://www.anthropic.com/research/building-strong-safety-evaluations

I also consulted the course's [minimum viable eval](https://academy.claude.com/courses/introduction-to-evals/build-a-minimum-viable-eval), [prompt iteration](https://academy.claude.com/courses/introduction-to-evals/iterate-the-prompt-before-you-upgrade-the-model) and [model choice](https://academy.claude.com/courses/introduction-to-evals/when-to-use-what-model) lessons, and the [multi-agent research article](https://www.anthropic.com/engineering/multi-agent-research-system).

No page failed to load, but I read most through a fetch tool that summarizes, not as full raw text. I did not open the linked [evals cookbook](https://platform.claude.com/cookbook/misc-building-evals), the course quiz, or the Bloom article found in search. My search for newer guidance was brief.

**Independence:** I did not open the repository, its memory files or other scratchpad files. However, project instructions loaded into my context described existing evals, including their names, purposes and folder structure. I set them aside, but overlap (especially generation/judging separation and a `runs/` folder) should not count as fully independent confirmation.