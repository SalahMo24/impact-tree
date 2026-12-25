# Strength gate: pull request review (2026-12-25)

Evidence, not a test: CI never runs this. Method: the golden-tests skill's strength gate
(docs/GOLDEN_TESTS_PLAN.md). Three seeders, each a subagent that never saw `test/` or `golden/`,
planted 12 bugs each in copies of the product; the first also made a rename-only refactor and a
rewrite of the page and the comment internals. Each copy ran against seven old files (288 tests:
`pr-overview-panel`, `pr-review-store`, `pr-review-data`, `pr-overview-html`, `review-comments`,
`review-threads`, `viewed-sync`) and the golden suite (`IMPACT_TREE_IMPL=<copy>`).

| Batch | Golden at first sight | Old tests | Golden now |
|---|---|---|---|
| original | 0 red | 0 red | 0 red |
| refactor | 0 red | 22 red | 0 red |
| rewrite | red (the harness knew an internal id) | 171 red | 0 red |
| 1, against one-step rows | 5 of 12 | 9 of 12 | 12 of 12 |
| 2, one-step rows and combinations of states | not completed: 2 of 7 | 4 of 7 | 12 of 12 |
| 3, against sequences | 11 of 12 | 10 of 12 | 12 of 12 |

Batch 3 was planted after the sequences were written and read only after its run. Five of its bugs
repeat ideas of batches 1 and 2, which the author had read; on the other seven golden and old each
caught six. "Golden now" includes rows added after a bug was seen, so it proves only that the row works.

Why batches 1 and 2 got through: every missed bug was visible to a person, but rows took one action
from a fresh window, and the bugs were in the step from one state to the next (resolve, then
reopen; a refused save, then Cancel). `sequences.js` walks those steps and checks after each.
The miss of batch 3 (150 checks said to be incomplete): the row asserted the counts and not that
the note was absent; CHK-05 and CHK-23 now do.

Deleted on this evidence: 239 of the 276 tests in six files (3,790 lines). Kept: what SPEC.md lists as not covered here.

Later the rows were compressed into tasks that share a window (merging, commenting, ...), which took
the suite from 46 s to about 10 s. No check was dropped: 218 rows became 216, as CAL-03 and CMT-23 are
now steps of CAL-02 and SUG-24. All 36 bugs were caught again, each by the rows of its own area, and
the refactor and the rewrite had 0 red. Of eight new bugs by a seeder who saw no tests, seven were
caught. The eighth took Cancel off a suggestion draft while a review is pending: of the three button
sets that change with a pending review, only the reply's was checked whole. SUG-07 and CMT-27 now
check the other two, and SUG-07 catches it.
