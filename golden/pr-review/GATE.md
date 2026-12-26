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

## Moving between two pull requests (2026-12-27)

The scripted GitHub got a second pull request that changes the same lines as the first, and 16
sequences (PSQ-01 to PSQ-16) walk what is under way x how it ends x coming back. A seeder who saw no
tests planted eight bugs that need two pull requests to show, in the store (2), the tab (2), the
marks, the comments, the ticks and the sidebar. The sequences, written before and not changed after,
caught 8 of 8; on the unchanged product they had 0 red. The four old files as they were caught 1 of 8.

Deleted on this evidence: 11 tests, among them all of `test/viewed-sync.test.js`. What each kept true:

| Deleted | Now |
|---|---|
| store: a load superseded; a queued write refused; a refresh overtaken; a pushed head | PSQ-02, PSQ-14; PSQ-09; PSQ-16; TAB-11 |
| tab: a merge that ends after its tab closed; the tab closes with the review | PSQ-06; TAB-12, PSQ-01 |
| marks: a refusal or a success for the old one; a tick of an analysis not shown | PSQ-07, PSQ-08; PSQ-14 (no rows to tick) |
| comments: where none can start; drafts when checkouts change | CMT-04, CMT-05, CMT-28, SUG-24; PSQ-11 |
