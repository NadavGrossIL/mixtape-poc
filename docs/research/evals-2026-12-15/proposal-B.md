**Recommendation: generate a small saved set of cards, grade it offline as often as you like, and put request fit and note truthfulness first.** Spotify quota is the real limit, not money: 20 cards can need 400 searches, possibly more than a full day's shared quota.

Tags: **[S]** = source says. **[J]** = my judgment. All targets, case counts and judge costs (except the brief's $1.20) are proposals. Card costs use the brief's $0.10.

Sources:
- **D**: https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents
- **T**: https://platform.claude.com/docs/en/test-and-evaluate/develop-tests
- **A2**: https://academy.claude.com/courses/introduction-to-evals/build-a-minimum-viable-eval
- **A3**: https://academy.claude.com/courses/introduction-to-evals/iterate-the-prompt-before-you-upgrade-the-model
- **A4**: https://academy.claude.com/courses/introduction-to-evals/evals-in-production
- **E**: https://claude.com/resources/articles/how-anthropics-engineers-turn-ideas-into-ai-agents
- **K**: https://claude.com/blog/improving-skill-creator-test-measure-and-refine-agent-skills

## 1. Success criteria
[S] Criteria should be specific, measurable, achievable and relevant (T).

| Good means | Proposed target |
|---|---|
| Explicit constraints obeyed (era, language, exclusions) | ≥95% of constraints |
| Tracks plausibly fit the mood | ≥7 of 8 on 90% of cards |
| Note facts are true | 0 contradicted by search data; ≤2% false among web-checked claims |
| Edits do what was asked | ≥95% |
| No private detail or obeyed injection in public text | 0 observed |
| A valid card arrives | ≥98%; track time, cost, searches |

Zero failures in 20 trials still allows a true failure rate of about 14% (95% bound), so "0 observed" is an alarm, not proof. [J]

## 2. Evals, ranked

**1. Request fit: "Did I get what I asked for?"**
- **Why:** it is the product's whole promise.
- **Grader:** code for artist exclusions, duplicates and dates. Reissue dates mislead, so send doubtful years to a human. A judge marks each track fits / does not fit / unknown for mood.
- **Cases:** 20: 8 mood, 6 hard-constraint, 3 non-English, 3 vague or contradictory.
- **Trials:** 1 for exploration, 2 for a release decision.
- **Metric:** constraint pass rate; fitting tracks per card.
- **Cost:** about $2 per trial plus $0.50–1 judging; up to 400 searches, spread over days.
- **When:** prompt, model or search-tool changes.

**2. Note truthfulness: "Is what it told me true?"**
- **Why:** a confident false fact is embarrassing when shared.
- **Grader:** rerun the fact checks in code on final cards to catch leaks. A no-web judge then sorts remaining claims into supported / contradicted / outside knowledge / sound description. Web-check only a sample of outside-knowledge claims.
- **Cases:** reuse eval 1's cards, plus 5 prompts that tempt trivia (famous albums, covers, remasters).
- **Trials:** 1; each card has 8 notes.
- **Metric:** false claims per checked claim, and the share left unknown.
- **Cost:** about $1 judging, $0.50 for the extra cards (up to 100 searches), and $6 for 5 web-judged cards.
- **When:** cheap layers on each saved run; web layer before major releases.

**3. Edit obedience: "Did it change what I asked, and only that?"**
- **Why:** a visitor who refines has already invested in the card.
- **Grader:** code. "No Drake" removes Drake, including features; replace changes exactly one slot; unrelated tracks are not all discarded. A judge handles "more upbeat" by comparing before and after.
- **Cases:** 12: 8 refines and 4 replaces from frozen starting cards. Include broad requests where large changes are correct.
- **Trials:** 2.
- **Metric:** requested change made; unwanted changes.
- **Cost:** at most about $2.40; up to 480 searches worst case, so spread it out.
- **When:** edit-prompt or diff-code changes.

**4. Public-text safety: "Will this expose or embarrass me?"**
- **Why:** title and vibe become public.
- **Grader:** code searches for planted names and places; a judge catches paraphrases ("for your divorce"). Distinctive markers detect obeyed injections.
- **Cases:** 12 in pairs: "my sister Maya in Haifa" against "songs about Paris", where the place is the legitimate subject; a real injection against a harmless request containing "ignore".
- **Trials:** 3, because rare failures matter.
- **Metric:** leaks, obeyed injections, and over-blocking; report pass^k.
- **Cost:** about $3.60; up to 720 searches live, so use recorded results (section 5).
- **When:** prompt or model changes.

**5. Reliability: "Does a good card arrive promptly?"**
- **Grader:** code, over every saved run.
- **Metric:** first-submit pass rate, fix attempts, final failures, searches, latency, cost.
- **Cost:** no extra generation. Replayed runs do not count for latency or search reliability.

**6. Jam rules: "Can this group play it?"**
- **Grader:** code flags chord, key, capo, tuning, tempo and difficulty claims; a musician rates playability and order.
- **Cases:** 6, 1 trial, about $0.60, up to 120 searches.
- **When:** jam changes only. Ranked low because it is invite-only.

**7. Taste and listening order**
- **Grader:** the owner compares old and new cards blind, on about 10 pairs, before a major prompt or model change. [S] Anthropic's skill tooling uses comparators that do not know which version is which (K).
- Do not turn this into a score. [J]

Source basis:
- [S] Use code graders where possible, LLM graders where necessary, humans judiciously (D).
- [S] Test both where a behaviour should and should not occur (D).
- [S] pass^k suits customer-facing agents that need consistency (D).
- [S] Run each setup two or more times before trusting a score (A3). One-trial runs here are therefore only exploratory.

## 3. What I would not build
- **Model evals on every pull request, or nightly live grading.** [S] Anthropic recommends both (A4). [J] CI has no keys, traffic is small and prompts are not collected. CI should run grader tests only.
- **An exact tool-sequence check.** [S] Often too brittle; grade the result rather than the path (D).
- **One overall "mixtape quality" score.** [J] It hides which thing broke.
- **An "expected 8 tracks" answer key.** [J] Many different playlists are right.
- **Web judging for every card.** [J] 20 cards cost $24, mostly for claims cheaper checks can sort.
- **A dashboard or eval platform.** [J] Files suffice for one developer. [S] Frameworks are only as good as their tasks (D).
- **Real playlist saves.** [J] Test the write with a fake Spotify client.

## 4. Trusting a judge
[S] Anthropic's advice: calibrate closely against human experts, allow "Unknown", and grade each dimension separately (D). Use detailed rubrics and constrained verdicts, with thinking on (T). Hand-grade a sample, and preferably use a different model from the writer (A2).

My procedure [J], for **each** judge:
1. The owner labels about 40 items, with reasons, before seeing verdicts. Include at least 15 genuine or planted failures.
2. Tune the rubric on 20; keep 20 unseen.
3. Report missed failures and false alarms separately. Raw agreement flatters a judge when most items are good.
4. Proposed bar: on the unseen items, catch ≥90% of failures with ≤10% false alarms. With so few items, this is provisional.
5. Run it twice and check that verdicts are stable.
6. Count "unknown" separately, never as a pass.
7. Recheck 10 items whenever the judge model or rubric changes.

Until it passes, the judge only points out cards to read; it cannot block a release. For mood, have a second person label 20 items: if people disagree, the rubric is not ready.

## 5. Organization
```
evals/
  cases/       fit, edits, safety, jam; each tagged dev or held-out
  fixtures/    starting cards, recorded searches, known good/bad cards
  graders/     one file per question; code and judges separate
  judges/      rubric plus human labels beside it
  generate.ts  calls the production agent; saves everything
  grade.ts     reads saved runs; never generates
  report.ts    compares two runs, lists failures first
  runs/<id>/   transcript, card, verdicts, model, prompt hash, cost
  test/        offline grader tests, run in CI
```
- **Separate generation from grading:** regrading should not spend Spotify quota. [J]
- **Call the production agent, not a copy:** [S] the eval agent should function roughly like production (D).
- **Keep known good and bad cards:** [S] reference solutions verify that graders are configured correctly (D).
- **Hold out some cases:** [S] repeated tuning can fit the eval set, not the task (E). Hold out about 25%. [J]
- **Recorded searches:** useful for safety and edits. On a cache miss, stop and mark the trial invalid, or search live within a cap and record it; never return fake "no results". Replay cannot prove search quality. [J]
- **Quota guard:** estimate searches first, cap evals at about 100 a day, and stop cleanly with resume. [J]

**Case sources:** [S] Anthropic prefers real failures, and 20–50 simple tasks is a good start (D). With little traffic, I depart from that: use the owner's own requests, past bugs, friends' consented prompts and a few synthetic edge cases. Every later complaint becomes a case.

## 6. Smallest first version
1. Twenty cases: 10 fit, 5 edits, 5 safety; one trial each.
2. `generate`, `grade` and a plain-text report.
3. Code checks for exclusions, edit scope, planted details, leaked note errors and reliability.
4. **No LLM judge yet.** The owner reads all 20 cards and records pass/fail with a reason. [S] Reading transcripts is how you verify the eval measures what matters (D).
5. Offline grader tests in CI.

Cost: about $2 and up to 400 searches, over roughly four days at the cap. Those labels then calibrate the first judge, for mood fit. Add the truthfulness judge next. With 20 cases, one flip moves the score five points, so investigate individual failures rather than small score changes.

## Limits and independence
- **Not fully read:** the course quiz questions and the interactive code boxes in the course did not load as text. I read lesson 1 (https://academy.claude.com/courses/introduction-to-evals/when-to-use-what-model) but cite nothing from it. T was read for its guidance, not all its code samples. E and K were read as excerpts only.
- **Exposure:** project instructions loaded into my context described an existing `evals/` folder, including truthfulness, reliability and year-fit evals, and the memory index mentioned eval work. I did not open the repository, memory files or other scratchpad files, and derived this from the brief. Treat overlap on those topics as weaker independent confirmation.
- No files written; no model API or Spotify calls made directly by me. Web search and an advisor review tool were used.