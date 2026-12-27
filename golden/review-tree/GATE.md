# Strength gate: what the rows of the review tree say (2026-12-27)

Evidence, not a test: CI never runs this. Method: the golden-tests strength gate
(docs/GOLDEN_TESTS_PLAN.md). Three seeders, each a subagent that saw neither `test/` nor `golden/`,
planted one bug per copy of the product. Each copy ran against the old files (212 tests, and
`tree-smoke.js`) and this suite (`IMPACT_TREE_IMPL=<copy>`), before the seeder's report was read.

| Batch | Golden at first sight | Old tests | Golden now |
|---|---|---|---|
| unchanged product | 0 red | 0 red | 0 red |
| 1, against one example per rule | 2 of 8 | 5 of 8 | 8 of 8 |
| 2, against pairs of facts | 6 of 10 | 4 of 10 | 10 of 10 |
| 3, with every kind of change and shape of function | 6 of 8 | 2 of 8 | 8 of 8 |

Read batches 2 and 3 with care: seven of their bugs repeat an idea of an earlier batch, which the author
had read. On the other eleven golden and old each caught five. So at first sight the suite is as strong
as the tests it replaces, not proven stronger; what it has beyond them are the rows added for each miss.
"Golden now" proves only that those rows work. The seeders like the same places, so a fourth batch
should be told to look elsewhere.

Why batch 1 got through: each rule had one example, and the bugs sat where two facts meet (callers
found, but the search incomplete; more flagged, but fewer files). In `reviews.js` RANK and those after
it hold pairs that differ in one fact, so that this fact alone decides.

## Deleted on this evidence

| Deleted | Now |
|---|---|
| `tree-grouping`, `tree-grouping-rules` | CAL-01, CAL-04, CAL-07 |
| `folder-tree` | ORD-02, ORD-04, FIL-01 |
| `path-tree` | FIL-02, FIL-05 |
| `test-reach-view` | TST-01 to TST-03, PRE-02, PRE-06 |
| `tree-characterization`: the five states with rows | VER, CAL, TST, PRE, SET; clicks and menus OPN-01 to OPN-04 |
| `tree-row-models`: 11 tests (sentences, row building, callers) | VER-02 to VER-11, CAL-01 to CAL-06, TST-01 |
| `review-tree-model`: 24 tests (rows, order, callers, tests) | ORD-01 to ORD-04, NAM, VER-11, CAL-01, TST, PRE-06 |
| `tree-cleanup`: 19 tests (colour, letter, names, words) | FIL-02, FIL-03, NAM, VER, CAL-04, SET |
| `not-analysed`: 3 tests | FIL-06, ORD-02 |

Dropped without a successor: which icon a row has; paths with backslashes (git gives slashes); what a row
says for a state the engine does not produce (no reason for an unknown, a search without a limit); the
order of two changes on one line; the exact wording of hovers.

Kept: ticks, filters, progress, the walk, the calm, loading and failed states, warnings, the legend,
repaints, the Details panel, cards, the command line, and `tree-smoke.js`, which caught none of the 26
bugs but also holds loading and warnings.
