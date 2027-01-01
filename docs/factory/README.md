# The feature factory

An experiment: an approved spec goes in, and a reviewed branch comes out, with no
person in between. A person approves the spec before the run and merges the pull
request after it.

- **The line** is `.claude/workflows/implement-from-spec.js`: implement, run the
  gate, review. `scripts/factory-run.sh` starts it in a separate worktree.
- **How to run it:** [the playbook](../playbooks/run-the-factory.md).
- **The ledger** is [RUNS.md](RUNS.md): one row for each run, with its cost, how it
  ended and what was learned. The raw results are in [runs/](runs/).
- **The plan** and its reasoning are in [plan.md](plan.md).

**Is it still used?** Rarely. The ledger has four rows, the last from 2026-08-30. Two
of those runs finished alone and became pull requests #1 and #3. The other two were
cut short, one by a time limit and one by an account limit. Jam mode
([spec 0006](../../specs/0006-jam-session-set.md)) went through the same line on
2026-11-23 and has no row. Most of the work since then was done without it.

What stayed in use is the gate (`npm run gate`) and the protection tiers in
[CLAUDE.md](../../CLAUDE.md).

The other files here belong to the time they were written:
[console-simplification.md](console-simplification.md) is a proposal for the page in
[tools/console](../../tools/console/), and
[security-never-tier-patches-2026-09-01.md](security-never-tier-patches-2026-09-01.md)
records changes that a person applied by hand.
