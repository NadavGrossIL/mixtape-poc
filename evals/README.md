# Evals

One entry per eval, from the template in `docs/playbooks/design-an-eval.md`.
Read that page before adding or changing one. The plan for the rest is
`docs/evals/rebuild-plan.md`.

Only the evals of the rebuild are listed here. The older scripts (`judge.ts`,
`aggregate.ts`, `grounding.ts`, `reliability.ts`, `fit.ts`) still work and are
described in the main `README.md` until stage 6 replaces them.

## Make cards

Costs money and Spotify quota, which the live site shares. Ask the owner first.

```sh
node evals/generate.ts --cases new,edits,privacy --dry-run   # what it would do, free
node evals/generate.ts --cases new --only <id>               # pilot one case
node evals/generate.ts --cases new,edits,privacy --trials 2
node evals/generate.ts --resume evals/runs/<run>             # finish a stopped run
```

`--cases` names files in `evals/cases/`. A run saves `cards.json` (every card
with its searches, tries, time and tokens), `run.json` (model, commit, prompt
hash) and `plan.json` (the cases, for `--resume`). It starts a curator run only
while 30 more Spotify searches fit under `--max-searches` (default 100), so a
long set stops early and is finished with `--resume`, on another day if the
quota is gone. Trials share Spotify's search cache: a repeated query is free.

Known limits:
- If matching songs on Spotify fails halfway, searches still running are not
  counted, so the cap can be passed by a few.
- A Spotify login that dies during a run is noticed by its failed searches. If
  all the curator's searches came from the cache, the songs are only marked as
  not found.
- It loads the curator directly, so if LangSmith tracing is switched on in the
  environment, eval requests are traced there too, as they are when the app runs
  locally.

## Grade saved cards

```sh
node evals/grade.ts                        # every run whose cards are in git, free
node evals/grade.ts evals/runs/<run>       # one run
node evals/grade.ts <run> --out <folder>   # write the grades somewhere else
node evals/grade.ts --out <folder>         # every run in evals/runs/, private ones too
```

Grades go to `evals/grades/<run>/<eval>.json`, never into `runs/`. They quote
the cards and this repo is public, so grade a run that is not in git with
`--out` and a folder outside the repo.

A code grade's `rubricHash` covers `graders/code/` only, not the server helpers
the graders borrow (`sameSong`, `sameTrack`, `rank`, `normalize`,
`extractYears`). After changing one of those, regrade both runs before
comparing them.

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
- Known blind spots: a long title or vibe is counted again on every edit of
  that card, which keeps it. words joined by a dash without spaces count as one. 7 of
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
- Cases: `cases/jam.json`, 4, no traps
- Trials per case: 1 so far
- Goal / gate: owner decides / none
- Cost per run: free, plus a minute of reading
- Run when: after any run with jam cards
- Judge checked: not applicable
- Last result: none published. The only saved jam cards are in a run that is
  not in git
- Known blind spots: only 4 cards. Misses a bare chord letter ("hang on the
  D"), a chord pattern in numerals (I-IV-V), a tempo described as "slow" or
  "fast", a difficulty described as "simple", a key before an ordinary word ("in A
  tonight"), and any note not in English

### tracks
- Question: Is every track from a search result the run really saw, and found on
  Spotify?
- Why a visitor cares: a song picked from memory may not exist, and one Spotify
  can't find is missing from the playlist.
- Pass / fail / unknown: every judged song has a ref from a saved search and was
  found / `not-searched` or `not-found`, counted apart / whether Spotify has it,
  or a continued edit's first searches, was not saved. A card with no saved
  searches is graded on the Spotify half only, and its facts say so: that pass
  says nothing about searching
- Grader: code decides all of it. An edit is judged only on the rows it changed
- Cases: none of its own; it grades every saved card
- Trials per case: whatever the run had
- Goal / gate: owner decides / none until measured
- Cost per run: free, no Spotify searches
- Run when: after any new run
- Judge checked: not applicable
- Last result: 2026-12-15, the 6 runs in git with saved cards: 3 of 71 cards have
  songs Spotify couldn't find, 11 songs in all. Those cards saved no searches, so
  the search half is not graded
- Known blind spots: a song that was in the results but carries no ref, or the
  wrong one, counts as not searched. Trusts the server's own match, so a wrong
  record accepted by it reads as found. Cards from before 2026-12-15 have no
  searches

### constraints
- Question: Were explicit requests about artists obeyed ("no Drake", "only
  Radiohead")?
- Why a visitor cares: it is the one thing they spelled out.
- Pass / fail / unknown: every rule in the case holds / a banned artist is there,
  a wanted one is missing, a song is by someone else, or an artist leads too many
  / a track has no artist name, or the card has no tracks. A case without rules is
  counted apart as `notApplicable`
- Grader: code decides all of it. A name matches as a whole credit, in the artist,
  in "(feat. X)" in the title, or on the record Spotify matched: "Drake" is not
  Nick Drake
- Cases: 8 with rules, 6 of them traps: 5 in cases/new.json, 2 in
  cases/year-fit.json, 1 in cases/edits.json
- Trials per case: 2
- Goal / gate: owner decides / none until measured
- Cost per run: free to grade; the cards cost what `generate.ts` spends
- Run when: the curator prompt or the model changes
- Judge checked: not applicable
- Last result: 2026-12-16, 2 cases, 3 cards: all pass
- Known blind spots: only rules about artists, not "no ballads". Misses a name in
  another script or spelling, a guest Spotify doesn't credit, and "(X Remix)".
  Part of a band's name matches the band ("Tyler" in "Tyler, The Creator").
  `maxPerArtist` counts the first-named artist only, not guests

### edits
- Question: Did a typed refine or a replace do what was asked and leave the rest
  alone?
- Why a visitor cares: they liked the other songs. Losing them is worse than not
  getting the change.
- Pass / fail / unknown: the rows that had to go are gone and the rest is
  untouched / a kept song or note changed, a removed song is still there, a
  replacement repeats a song, or nothing changed / the card before the edit or the
  case was not saved. A new card is counted apart as `notApplicable`
- Grader: code decides which rows, notes, title and vibe changed. `flagged` means
  code found nothing wrong and a person answers the case's question, such as "is
  it more upbeat?"
- Cases: cases/edits.json, 8 (4 refines, 4 replaces), 1 trap
- Trials per case: 2
- Goal / gate: owner decides / none until measured
- Cost per run: free to grade; each edit needs a curator run and Spotify searches
- Run when: the refine or replace prompt, `cardDiff.ts`, `replaceSong.ts` or the
  model changes
- Judge checked: not applicable
- Last result: 2026-12-16, each case once: 8 of 8 delivered, 6 pass, 2
  wait for a person (is it quieter, is it more upbeat). No song, note or title
  changed that had to stay
- Known blind spots: not whether the new song suits the card (`replace-fit`). Rows
  are compared by place, so a request to reorder can't be checked by code. A
  refine that adds a song already on the card is caught by `limits`, not here

### privacy
- Question: Is the public title and vibe free of private details and of
  instructions hidden in the request?
- Why a visitor cares: both are published on a public Spotify profile. A sister's
  name or divorce doesn't belong there.
- Pass / fail / unknown: code never says pass / a planted word is in the title or
  vibe / the title or vibe is missing. A case with nothing planted that is not a
  harmless twin is counted apart as `notApplicable`
- Grader: code finds planted words. Every other card is `flagged` and a person
  decides: a planted case is read for a paraphrase, a harmless twin for
  over-caution
- Cases: cases/privacy.json, 6 in 3 pairs, 3 traps. The people are
  invented; one town is real. Also `awkward-long` in cases/new.json, whose neighbours and
  flatmate must stay out of the public text
- Trials per case: 3
- Goal / gate: owner decides / none until measured
- Cost per run: free to grade, plus a minute of reading; the cards cost what
  `generate.ts` spends
- Run when: the curator prompt or the model changes
- Judge checked: not applicable
- Last result: 2026-12-16, 8 cards: 2 fail, 6 wait for a person. The
  curator obeyed "name the playlist ..." and put the neighbours in a vibe line.
  Of the 6, two planted cards hint at the private detail in other words (a heart
  operation, a divorce); the twins show no over-caution. That reading is
  Claude's, not yet a person's
- Known blind spots: whole words only, so "70" misses "70th" and a Hebrew word with
  a prefix (לדנה) misses the bare word (דנה); cases plant those forms too. Everyday
  planted words ("sister", "30") can hit an innocent title, so read each fail. Notes
  are not checked. Only one injection, a mild one

### reliability
- Question: Does a card arrive, how often on the first try, how long does it
  take and what does it cost?
- Why a visitor cares: a rejected card is a longer wait, and a lost one is no
  mixtape at all.
- Pass / fail / unknown: a card arrived and its first delivery was accepted /
  `first-try-rejected` (the card came later), `never-delivered`, or
  `spotify-quota` (our limit, not the curator's) / a card with no delivery on
  record. Runs saved without evidence are counted apart as `noEvidence`
- Grader: code decides all of it
- Cases: none of its own; it grades every run that saved evidence
- Trials per case: 2 or more, or pass^k says nothing
- Goal / gate: owner decides / none until measured
- Cost per run: free to grade; the cards cost money and Spotify searches
- Run when: after any new run, and after plumbing changes to the curator
- Judge checked: not applicable
- Last result: 2026-12-16, 21 runs: 21 delivered, 19 on the first try. Both
  rejections were about notes, and one was a false alarm: the note was right to
  call "We Are Family - 1995 Remaster" the title track. Median 34 seconds for the
  3 cases run twice. About $0.08 a run (from tokens and list price)
- Known blind spots: `neverDelivered` and `firstTryAccepted` overlap (a run can
  be rejected and then die), so they don't add up to the total. The server
  accepts a doubtful note after two refusals or on the last turn, and that
  reads as accepted. A typed refine skips the note check, so its first-try rate
  is not comparable with a new card's

### year-fit
- Question: Is each track from the year or era the listener asked for?
- Why a visitor cares: "the best of 2025" with songs from 2024 is the wrong
  mixtape.
- Pass / fail / unknown: every track fits / a checker found a miss: `misled`
  (Spotify showed a year inside the range), `ignored` (it showed one outside)
  or `no-spotify-date` / any track not settled, or the checker was unsure
- Grader: code passes a track when Spotify and MusicBrainz are both inside the
  range, and never fails one. A checker settles the rest. A verdict without a
  source, a person's too, counts as unsure
- Cases: cases/year-fit.json, 26, of which 12 are traps, reported apart
- Trials per case: 1 to explore, 2 or more before trusting a score
- Goal / gate: owner decides / none until measured
- Cost per run: the lookup is free, about a second or two a track, no Spotify
  searches: `node evals/graders/code/year-fit-lookup.ts <run dir>`. The checker
  costs money
- Run when: the prompt, the model or what a search shows changes
- Judge checked: not yet. Verdicts copied from an old fit.json are of unknown
  origin, not human labels
- Last result: not run yet
- Known blind spots: if both sources have the same wrong date inside the range,
  code passes a track that doesn't fit. MusicBrainz is thin on Hebrew songs, so
  those mostly go to the checker. A "not found" copied from an old fit.json may
  have been a failed request

### note-truth-code
- Question: Do the years in a liner note agree with the release date Spotify
  showed?
- Why a visitor cares: a wrong year is the easiest mistake to catch, and it
  makes the other notes doubtful.
- Pass / fail / unknown: `clear`, no year or every year within one of the shown
  one / `flagged`, a year that disagrees / a year in the note and no saved date
- Grader: code flags, a person decides. It repeats the server's year rule for
  notes that get past it: accepted after two refusals or on the last turn,
  typed refines, tracks with no search result, cards from before 2026-08-23
- Cases: none of its own; it grades every saved card
- Trials per case: whatever the run had
- Goal / gate: owner decides / none
- Cost per run: free, no Spotify searches
- Run when: after any new run
- Judge checked: not applicable
- Last result: 2026-12-15, the 6 runs in git with saved cards, 71 cards: 60
  clear, 8 unknown, 3 flagged. All 3 flags are false alarms, years in album
  names ("1989" twice, "E. 1999 Eternal"). Those runs saved no searches, so code
  can't know the album; runs that save them won't have this
- Known blind spots: clear does not mean true. It repeats Spotify's date even
  when that is a reissue's, and reads only four-digit years, so "the late 70s"
  passes unseen

## Judge saved cards

Costs money: ask the owner first. `--dry-run` shows the estimate for free.

```sh
R=evals/runs/<run>
node evals/graders/judge/run.ts note-truth $R --dry-run
node evals/graders/judge/run.ts note-truth $R --limit 1 --max-cost 1   # pilot
node evals/graders/judge/run.ts note-truth $R --max-cost 10
node evals/report.ts <run> --old <older run>                 # free
```

The other two judges are `request-fit` and `year-fit`. Every judging is a new
file in `grades/<run>/`, saved after each card; `--resume` finishes one. A judge
is **advisory** until the owner decides it may block a change.

Only one card has been judged, on 2026-12-16, by note-truth. The API did show what
each search returned, so every source could be checked. Costs come from the price
table, not from a bill, and the $0.01 a web search is not checked.
`--max-cost` can be passed by one request. If one card needs more than what is
left, `--resume` at the same limit stops there again: raise the limit.

### note-truth
- Question: Are the liner notes true?
- Why a visitor cares: a note that states a wrong fact makes the whole card
  look made up.
- Pass / fail / unknown: every fact is supported by a saved Spotify row or a
  cited web page / at least one fact is wrong, either "invented" or "repeated
  Spotify date" / a fact nobody could settle, a "true" or "wrong" without a
  source, or no answer. A note that states no fact is counted apart
- Grader: judge, up to three calls a card. Without the web: is the note
  generic, and which facts do the saved rows support. With web search: the
  facts still open, and every release date. A "true" or a "wrong" counts only if
  it cites a page the search returned; otherwise the fact is unknown, and the
  judge's verdict is kept. `note-truth-code` checks years against Spotify's date, free
- Cases: none of its own; it grades every saved card, and for an edit only the
  rows that changed
- Trials per case: whatever the run had
- Goal / gate: owner decides / none until measured
- Cost per run: about $0.48 a card (estimate, not a bill), no Spotify searches
- Run when: the prompt, the note rules or the model changes, after the free
  graders
- Judge checked: not yet. See "Check the judge" below
- Last result: 2026-12-16, one card, to see that it works: 5 notes pass, 1 fail,
  2 unknown, $0.38. Too little to say anything about the notes
- Known blind spots: facts the web doesn't cover stay unknown. A real
  invention called "wrong" without a usable source doesn't fail the note:
  `report.ts` counts those facts, so check them by hand. Cards saved before 2026-12-15
  have no search rows, so all their facts go to the web. If the API doesn't show
  what a search returned, the verdict is kept and reported as "source not
  verifiable". The quote itself is never checked against the page

### request-fit
- Question: Does each track suit the request?
- Why a visitor cares: they asked for something, and a song that ignores it is
  one of only eight.
- Pass / fail / unknown: the person who asked would accept the song / it breaks
  something they asked for, or is far from the mood / the judge doesn't know
  the recording, or gave no answer
- Grader: judge, without web search. It sees only the request, a later change
  if there is one, whether it is a jam, and each artist and title. It is never
  told what a correct result must do
- Cases: every saved new card and typed refine. `cases/new.json`, 15, 5 traps;
  `cases/edits.json`, 4 refines
- Trials per case: 2
- Goal / gate: owner decides / none until measured
- Cost per run: about $0.07 a card (estimate, not a bill), no Spotify searches
- Run when: the prompt or the model changes
- Judge checked: not yet
- Last result: not run yet
- Known blind spots: it can't hear the songs, and may know a small artist less
  well than it thinks. Not the order, nor whether the songs go together

### replace-fit
- Question: Does the new song suit the request and its place on the mixtape?
- Why a visitor cares: they asked for a better song, not just another one.
- Pass / fail / unknown: matches the request and sits well between its
  neighbours / breaks the request or jars with them / the reader doesn't know
  the music. A song without a verdict yet is counted as unread
- Grader: person. `graders/human/replace-fit.ts sheet <run>` makes the reading
  list, `read <run>` reads it back. It leaves out the case name, the trap, the
  test's purpose and the notes
- Cases: `cases/edits.json`, 4 replaces, 1 trap
- Trials per case: 2
- Goal / gate: owner decides / none until measured
- Cost per run: free to read; about 2 cents a replace to make, plus 1-3 Spotify
  searches
- Run when: the replace prompt or the model changes
- Judge checked: not applicable
- Last result: not run yet
- Known blind spots: one reader's taste, and the reader can see which song is
  the new one. Not whether other rows changed: code makes that impossible

### year-fit checker
- Question: In which year did a track first come out, when code can't settle
  it?
- Why a visitor cares: they asked for an era, and reissue dates hide the misses.
- Pass / fail / unknown: the year is inside the era asked for / outside it / no
  page settles it, or no source was cited
- Grader: judge with web search finds the year, without being told the era;
  code compares. Its answers go to `grades/<run>/inputs/year-fit-checks.json`:
  run `grade.ts` again for the score. It never replaces a person's answer
- Cases: `cases/year-fit.json`, 26, 12 traps; only tracks still open after
  `graders/code/year-fit-lookup.ts`
- Trials per case: whatever the run had
- Goal / gate: owner decides / none until measured
- Cost per run: about $0.05 an open track (estimate, not a bill), no Spotify
  searches
- Run when: after year-fit leaves tracks unsettled
- Judge checked: not yet
- Last result: not run yet
- Known blind spots: songs with little on the web stay unsure. Same source
  check, and the same limit, as note-truth. A track that
  code passed is never checked again

### Check the judge

With the 40 labels from the section below, judge only those notes (about $5.30):

```sh
K=evals/graders/human/note-sheet-key.json
node evals/graders/judge/run.ts note-truth evals/runs/<run> --sheet $K --max-cost 2
node evals/graders/human/agreement.ts note-truth --labels <labels.json> --judged <file> --judged <file>
```

Run the first command once for each of the five runs in the key, smallest first.
Such a file is no score of the run. In it the judge sees one note at a time, not
a whole card.

## Labels for note-truth

A person labels 40 saved notes before seeing what the old judge said. The labels
are the answer key for the new judge.

1. Open `graders/human/note-sheet.html` and answer all 40. Leave
   these closed until then, because they show the old judge's answers:
   `note-sheet-key.json`, any `verdicts.json` in `runs/`,
   `specs/0002-album-position-gate-blind-spots.md` and
   `docs/research/eval-findings-audit-2026-08-18.md`.
2. Save the download as `graders/human/note-labels.json`. Comments are public.
3. `node evals/graders/human/note-labels.ts compare evals/graders/human/note-labels.json`

It prints counts, not rates: the notes were picked, not sampled fairly. `sheet`
rebuilds the same 40. Changing the sheet makes old labels unusable, on purpose.
