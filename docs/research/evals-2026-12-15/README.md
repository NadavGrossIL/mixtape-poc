# Evals research, 2026-12-15

Raw material behind `docs/evals/rebuild-plan.md`. The plan is what we decided;
these files are kept as written and may disagree with it.

| File | What it is |
|---|---|
| `brief.md` | The product description the three proposals worked from |
| `proposal-A.md`, `-B.md`, `-C.md` | Three eval designs, written separately |
| `comparison.md` | A fourth agent (Fable) comparing them with the evals we had |

## How much to trust them

- **Not three independent votes.** The proposals came from the same model
  reading mostly the same Anthropic pages. All three were also shown a short
  description of our existing evals through auto-loaded project instructions.
  Their agreement counts most on what we did not have: request fit, edits and
  privacy.
- **All targets and label counts in them are suggestions**, not measurements.
- **Some sources were read only in part.** Each file says which.

## Where the plan differs from `comparison.md`

- It keeps the judge and calibrates it. We rewrite it: past cost stopped being
  a reason to keep code, and the old format conflicts with the guidance.
- It puts all graders in one folder. We split them into code, judge and human.
- It counts 11 long vibe lines. One has a lone dash counted as a word; 10 is right.
- It counts 3 "Vandalist" rejections on 2026-11-29. The saved summaries show 4.
- It counts "easy" in a jam note as a broken rule. The note says a sway "makes
  it easy for two voices to find harmony", which does not call the song easy.
