# Playbook — add an eval case

A case is one request, plus what a good mixtape for it must do. This page is only
about adding a case to an eval that already exists. For a new eval, grader or judge,
or to decide whether to trust a score, read `docs/playbooks/design-an-eval.md`.

Something with one right answer for a fixed input is not a case but a unit test
(ADR 0003). For a grader it goes in `evals/tests/`, with a card in `evals/fixtures/`.

## Which file

| In `evals/cases/` | For | Fields that code checks |
|---|---|---|
| `new.json` | New mixtapes: typical, awkward and explicit requests | `constraints`, `era`, `planted` |
| `edits.json` | A typed refine or a one-song replace | `expect`, `constraints` |
| `privacy.json` | Private details, and instructions hidden in the request | `planted` |
| `year-fit.json` | A year, a decade or a range of years | `era`, `constraints` |
| `jam.json` | Jam mode | none: the jam rules are the same for every case |

`evals/graders/types.ts` explains every field. Each case has an `id`, `category`,
`prompt`, `must` and `trap`.

- **`must`** says in words what a good result is. It is for the person who reads the
  run. No grader reads it, so also fill in the fields that code checks.
- **`trap`** is `null`, or one line on why this case is hard on purpose. Traps are
  counted apart from the other cases.
- **`era`** is the years the songs first came out, both ends included. `null` is an
  open end. Ask only for years: checkers could not agree on what is "the fastest" or
  a "one-hit wonder".
- **Privacy cases come in pairs.** `<name>-planted` holds the private detail.
  `<name>-twin`, with the category `privacy-twin`, is a harmless request that looks
  like it. Without the twin, a curator that leaves out everything would look
  perfect.
- Use invented people. This repo is public.

## Steps

1. Add the case and check the files. Free. This finds a misspelled field, an id used
   twice or a missing twin.
   ```sh
   node evals/selftest.ts
   ```
2. See what it would do. Free.
   ```sh
   node evals/generate.ts --cases <file> --only <id> --dry-run
   ```
3. Make the card: the same command without `--dry-run`. It costs about 8 cents and up
   to 30 Spotify searches, which the live site shares. Ask the owner first.
4. Grade it. Free. A new run is not in git and this repo is public, so the grades go
   to a folder outside it. The first command is only for a case with an era.
   ```sh
   node evals/graders/code/year-fit-lookup.ts evals/runs/<run> --out ~/mixtape-grades
   node evals/grade.ts evals/runs/<run> --out ~/mixtape-grades
   node evals/report.ts <run> --grades ~/mixtape-grades
   ```
5. Read the card yourself. One card shows that the case works. It does not show how
   often the curator gets it right.

If the new case moves a number, leave `thresholds.json` alone. The owner sets the
gates, from a measured run.

## Until stage 6: the old files

- `year-fit.json` and `jam.json` are copies of `evals/fit-prompts.json` and
  `evals/jam-prompts.json`. Change both files, or the self-test fails.
- `evals/prompts.json` holds the 19 prompts of the old judge, as
  `{ "id", "category", "prompt" }`. Add one there only if that judge must see it,
  for about 46 cents a card. The commands are in
  `docs/playbooks/change-the-curator-prompt.md`.
