# Strength gate: MCP area (2026-12-05)

Evidence, not a test: CI never runs this. Method: the golden-tests skill's strength gate
(docs/GOLDEN_TESTS_PLAN.md). An independent seeder (a subagent that never saw `test/` or `golden/`)
wrote 12 bugs, a rename-only refactor and an output-layer rewrite of `src/mcp/` and the engine
pieces its tools call. Each variant ran against the old MCP tests (`test/mcp-checkout.test.js` +
`test/mcp-server.test.js`, 47 tests) and the golden suite (`IMPACT_TREE_IMPL=<worktree>`).

| Variant | Promise broken | Old tests red | Golden rows red | Verdict |
|---|---|---|---|---|
| original | – | 0 | 0 | must be 0: ok |
| refactor | – (renames, log wording) | 2 | 0 | golden ok; old pinned log wording |
| rewrite | – (extra field, list order, reworded errors) | 10 | 0 | golden ok; old pinned open choices |
| bug-01 | pageSize 200 refused | 2 | 21 | killed by both |
| bug-02 | `--deadline-ms 600000` refused | 0 | MCP-003 | golden only |
| bug-03 | get_source returns 401 lines | 0 | MCP-083 | golden only |
| bug-04 | exactly 200 search hits reported incomplete | 0 | MCP-088 | golden only |
| bug-05 | evidence window one line too far below | 0 | MCP-074 (added) | golden only, after the fix below |
| bug-06 | get_source head and base swapped | 1 | MCP-080, 081, 085 | killed by both |
| bug-07 | `src/../../x` accepted | 0 | MCP-049, 092 (added) | golden only, after the fix below |
| bug-08 | `complete: callersComplete !== false` | 0 | 0 | equivalent through the entry point: the engine always sets a boolean (`src/engine/analyze.js:562`) |
| bug-09 | no-editor submit says `stored: true` | 4 | MCP-069, 071 | killed by both |
| bug-10 | GITHUB_TOKEN logged on stderr | 0 | 69 (leak scan on every row) | golden only |
| bug-11 | a bad option exits 0 | 1 | MCP-004..007 | killed by both |
| bug-12 | TypeScript caller `test` flag from the wrong file | 0 | MCP-023, 027 | golden only |

Kills: golden 11 of 12 (the 12th cannot be observed from outside), old 4 of 12. Refactor and rewrite:
golden 0 failures, old 2 and 10.

Misses found by the gate, and their fix (both "scenario selection"):
- bug-05: the ±1 evidence limit was checked only above the call. Added MCP-073/074, the side below.
- bug-07: path refusal was checked only for a leading `../`. Added MCP-049/092, `..` mid-path.

Single-kill bugs (02, 03, 04, 05) are each killed by the boundary row written for that limit, not by
accident. After the added rows (90 in all), original, refactor, rewrite and bug-01 were re-run
(0 / 0 / 0 / 21 golden failures); bug-05 and bug-07 were re-run after their rows were added.

Replaced and deleted on this evidence: `test/mcp-checkout.test.js` (all 4 tests) and 14 headless
tests of `test/mcp-server.test.js`. Kept, not yet covered by golden rows: the editor bridge
(submits stored, editor base and head, one-pass stamps, editor windows), seams, merge hints,
mirrors, entry caveats, C# and Go answers, the supervisor.
