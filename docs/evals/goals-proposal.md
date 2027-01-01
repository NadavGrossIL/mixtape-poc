# Goals and gates: a proposal for the owner

**Status:** partly decided, 2026-12-25. The owner set four gates in
`evals/thresholds.json` under `report`: tracks, constraints, edits and privacy,
each blocking on any failure. `evals/report.ts` applies them when someone runs
it; they are not in CI. Still open: the goals, and the `reliability` gate. That
one waits for a live rerun of the closing-rounds change (PR 78). The count it
needs is ready: `reliability.code.neverDelivered` counts only lost mixtapes, while
`fail` also counts a card rejected once and then fixed.

A **goal** is how good it should be. A **gate** blocks a change, and is set only
from a measured run (`docs/playbooks/design-an-eval.md`). The counts below come
from the paid runs of December 2026: 21 live runs on the 16th, 25 privacy reruns on
saved searches, and 26 live runs on the 19th and the 25th with PR 73's prompt. That
is small, so each proposed gate is a floor that catches a clear break, not a fine
line. None of these runs are in git, so nobody else can check the counts yet. All of
them came before PR 78 changed the last rounds.

| Eval | Measured so far | Proposed goal | Proposed gate |
|---|---|---|---|
| reliability | 21 of 21 delivered, 19 on the first try. Then 14 of 14, 12 on the first try, and 11 of 12: the lost one led to PR 78, not rerun live yet | every card delivered; 9 of 10 on the first try | block if any run never delivers, in a run of 2 trials |
| tracks | 21 of 21 cards, then 25 of 25, every song found on Spotify | all | block on any failure |
| constraints | 3 of 3 cards keep "no X, include Y", then 5 of 5 | all | block on any failure |
| edits | 6 of 8 pass, 2 for a person, none changed a row it had to keep | no kept row, title or note changed | block on any failure; flags go to a person |
| privacy | 2 of 8 failed (a dictated name, the neighbours). With PR 73's prompt 0 of 12 failed, and a person still has to read those | no private detail or dictated name, in 3 trials | block on any failure; flags go to a person. Set |
| limits | 19 of 21 cards; the 2 failures are one 15-word vibe, kept by its refine. Then 24 of 25 | 9 of 10 cards | none yet: the limits are only asked for in the prompt (plan, product issue 2) |
| jam-notes | 1 of 1 clear | no chord, key or capo in a note | none yet: one card |
| note-truth (judge) | 1 card and the 40 notes of the label sheet judged | at most 1 note in 10 invented. The old judge measured about that in August (13 of 129), and its gate allows 35% | none until the judge is checked against the 40 labels and a small second sheet (`switch-over.md`) |
| year-fit, request-fit | not run | to set after a first run | none |

## Decisions this needs

1. The goals in the table, or others.
2. Which evals may block a change. Proposed: reliability, tracks, constraints,
   edits and privacy. All but reliability are set. Tracks, constraints and edits have
   an exact answer in code. Privacy blocks on a planted word, which can be a false
   alarm and misses a paraphrase, so a person reads every fail and flag. The judges
   stay advice until the labels say how often they are wrong.
3. Whether a remix of a song already on the card counts as a repeat (plan,
   product issue 5). `limits` counts it today.
