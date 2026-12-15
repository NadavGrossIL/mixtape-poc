# Evals

One entry per eval, from the template in `docs/playbooks/design-an-eval.md`.
Read that page before adding or changing one. The plan for the rest is
`docs/evals/rebuild-plan.md`.

Only the evals of the rebuild are listed here. The older scripts (`judge.ts`,
`aggregate.ts`, `grounding.ts`, `reliability.ts`, `fit.ts`) still work and are
described in the main `README.md` until stage 6 replaces them.

## Grade saved cards

```sh
node evals/grade.ts                        # every run in evals/runs/, free
node evals/grade.ts evals/runs/<run>       # one run
node evals/grade.ts <run> --out <folder>   # write the grades somewhere else
```

Grades go to `evals/grades/<run>/<eval>.json`, never into `runs/`. They quote
the cards and this repo is public, so grade a run that is not in git with
`--out` and a folder outside the repo.

The graders' own tests are in `evals/tests/`, on cards from `evals/fixtures/`.
`selftest.ts` runs them, so the gate does too.

### limits
- Question: Are the title, vibe and note word limits kept, with 8 different
  songs?
- Why a visitor cares: long lines crowd the card, and a song that comes twice
  wastes one of eight places.
- Pass / fail / unknown: title up to 5 words, vibe up to 14, every note up to
  18, 8 different songs / anything over, blank, missing or repeated / the run
  never delivered a card, which is counted apart as `noCard`
- Grader: code decides all of it. A word is a token with a letter or digit in
  it, so a lone dash doesn't count. "Same song" is the server's own rule
  (`sameSong` in `server/lc/replaceSong.ts`): a remaster, remix or live take is
  the same song, a cover is not
- Cases: none of its own; it grades every saved card
- Trials per case: whatever the run had
- Goal / gate: owner decides / none
- Cost per run: free, no Spotify searches
- Run when: after any new run
- Judge checked: not applicable
- Last result: 2026-12-15, all 9 runs with saved cards: 27 of 99 cards fail.
  10 vibes, 1 title and 26 of 792 notes are over; 2 cards hold a song and its
  remix, and 1 of them fails for nothing else. `grades/` has the 6 runs that are in git: 21 of 71 cards, with 8
  vibes, 1 title, 22 notes and both repeats
- Known blind spots: words joined by a dash without spaces count as one. 7 of
  the 26 long notes come from one card, so notes are not independent. Most
  cards are from the curator that was replaced on 2026-11-21

### jam-notes
- Question: Do jam notes avoid chords, keys and the rest of the list
  `JAM_RULES` bans (`server/curator.ts`)?
- Why a visitor cares: the curator can't hear the song. A wrong chord or key
  stops a room full of people mid-song.
- Pass / fail / unknown: no banned thing in any note / a note states a chord,
  key, capo, tuning, tempo or difficulty / not a jam card, which is counted
  apart as `notApplicable`
- Grader: code flags, a person confirms. `clear` means no pattern matched;
  `flagged` is a question, not a failure. "Keys carry the whole room" (the
  instrument) and "easy for two voices" are flagged and innocent
- Cases: `jam-prompts.json`, 4, no traps
- Trials per case: 1 so far
- Goal / gate: owner decides / none
- Cost per run: free, plus a minute of reading
- Run when: after any run with jam cards
- Judge checked: not applicable
- Last result: none published. The only saved jam cards are in a run that is
  not in git
- Known blind spots: only 4 cards. Misses a bare chord letter ("hang on the
  D"), a chord pattern in numerals (I-IV-V), a tempo described as "slow" or
  "fast", a difficulty described as "simple", and any note not in English

## Labels for note-truth

A person labels 40 saved notes before seeing what the old judge said. The labels
are the answer key for the new judge.

1. Open `graders/human/note-sheet.html` and answer all 40. Leave
   `note-sheet-key.json` and the runs' `verdicts.json` closed until then.
2. Save the download as `graders/human/note-labels.json`. Comments are public.
3. `node evals/graders/human/note-labels.ts compare evals/graders/human/note-labels.json`

It prints counts, not rates: the notes were picked, not sampled fairly. `sheet`
rebuilds the same 40. Changing the sheet makes old labels unusable, on purpose.
