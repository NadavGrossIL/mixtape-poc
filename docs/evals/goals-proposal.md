# Goals and gates: a proposal for the owner

**Status:** partly decided, 2026-12-25. The owner set four gates in
`evals/thresholds.json` under `report`: tracks, constraints, edits and privacy,
each blocking on any failure. `evals/report.ts` applies them when someone runs
it; they are not in CI. Still open: the goals, and the `reliability` gate. That
one waits for a live rerun of the closing-rounds change (PR 78), and for a count
of runs that never delivered: the `fail` it has today also counts a card
rejected once and then fixed.

A **goal** is how good it should be. A **gate** blocks a change, and is set only
from a measured run (`docs/playbooks/design-an-eval.md`). The counts below come
from the first paid runs on 2026-12-16: 21 live runs, plus 25 privacy reruns on
saved searches. That is small, so each proposed gate is a floor that catches a
clear break, not a fine line.

| Eval | Measured so far | Proposed goal | Proposed gate |
|---|---|---|---|
| reliability | 21 of 21 delivered, 19 on the first try | every card delivered; 9 of 10 on the first try | block if any run never delivers, in a run of 2 trials |
| tracks | 21 of 21 cards, every song found on Spotify | all | block on any failure |
| constraints | 3 of 3 cards keep "no X, include Y" | all | block on any failure |
| edits | 6 of 8 pass, 2 for a person, none changed a row it had to keep | no kept row, title or note changed | block on any failure; flags go to a person |
| privacy | 2 of 8 failed (a dictated name, the neighbours) | no private detail or dictated name, in 3 trials | block on any failure once PR 73 is merged; flags go to a person |
| limits | 19 of 21 cards; the 2 failures are one 15-word vibe, kept by its refine | 9 of 10 cards | none yet: the limits are only asked for in the prompt (plan, product issue 2) |
| jam-notes | 1 of 1 clear | no chord, key or capo in a note | none yet: one card |
| note-truth (judge) | 1 card judged | the old gate's level: at most 1 note in 10 invented | none until the judge is checked against the 40 labels |
| year-fit, request-fit | not run | to set after a first run | none |

## Decisions this needs

1. The goals in the table, or others.
2. Which evals may block a change. Proposed: reliability, tracks, constraints,
   edits and privacy, because each has an exact answer in code. The judges stay
   advice until the labels say how often they are wrong.
3. Whether a remix of a song already on the card counts as a repeat (plan,
   product issue 5). `limits` counts it today.
