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

# Strength gate: languages (G2, 2026-12-05)

Same method, on the language rows (`language-scenarios.js`, sessions goShop, pyShop, javaShop,
csShop, plus pyJobs). Two seeders, each a subagent that never saw `test/` or `golden/`; each
variant ran against the old candidate files (go/python/java/csharp `-syntactic-index`,
`-syntactic`, `-signature`, `-rules`) and the golden language rows (`IMPACT_TREE_IMPL=<worktree>`),
one variant at a time, ~12 s each. No refactor or rewrite variant this round: every language row
compares lists `unordered` and codes, never text.

| Variant | Promise broken | Old files red | Golden at first | Golden after added rows |
|---|---|---|---|---|
| original | – | 0 | 0 | 0 |
| bug-01 | Go: a method one interface declares loses `dispatch-not-followed` | go-syntactic-index | 0 | MCP-111 |
| bug-02 | Go: `func main` under `scripts/` is a `main`, not a `dev-tool` | 0 | 0 | MCP-108 |
| bug-03 | Python: a typed parameter with a default is `required-param` | python-signature | 0 | MCP-144, 145 |
| bug-04 | Python: a test file outside a tests folder loses `test` | python-rules | 0 | MCP-139 |
| bug-05 | Java: removing `static` is not `access-changed` | java-signature | MCP-171 | MCP-171 |
| bug-06 | Java: a varargs call with no variadic argument is not a caller | 0 | 0 | MCP-173 |
| bug-07 | C#: a `[NonAction]` method is an HTTP entry | 0 | 0 | MCP-209 |
| bug-08 | C#: a call with the most arguments an overload takes is dropped | csharp-syntactic-index | 15 rows | 16 rows |
| bug-09 | Go: a `(T, error)` result change is not `return-changed` | go-signature | 0 | MCP-109 |
| bug-10 | Python: `from ..m import f` resolves one level too low | python-syntactic-index | 0 | MCP-138 |
| bug-11 | Java: `*Tests.java` outside `src/test/` is not a test | java-rules | 0 | MCP-173 |
| bug-12 | C#: narrowing `protected` to `private protected` is not `access-changed` | csharp-signature | 0 | MCP-207 |

Round 1 (bugs 01–08): golden 2 of 8 at first, 8 of 8 after one row or fixture shape per miss; old
5 of 8. Round 2 (bugs 09–12, blind to the round-1 fixes): golden 0 of 4 at first, 4 of 4 after;
old 4 of 4.

Reading: every miss was "scenario selection" (a shape the fixtures did not hold), never a row
asserting the wrong field. The blind round says the fixtures still hold far fewer shapes than the
old unit files (~180 cases on signatures, rules and import/receiver resolution), so kills after
the added rows are evidence for those twelve shapes only.

Follow-up seen while writing rows (product, not this change): a C# function with no callers in a
full checkout answers `pr-files-only` (`src/engine/resolver-syntactic.js:93` assumes a preview);
rows avoid that case.

## Port, then a third blind round (2026-12-05)

On the owner's choice, each language's old cases were ported as fixture shapes before deleting
(per-case tables kept outside the repository): Go ~22 cases ported, Python ~21, Java ~17, C# ~30;
cases not observable through MCP (header offsets, render functions, project-of helpers, size
budgets, recorded language-server parity, preview paths, reason text) were skipped. 115 language
rows after the port. Two answers differed from an old test and were left unpinned: removing
Python `@property` with the header line unchanged lists no change (old: `type-changed`); a
header-only edit with no signature kind lists `body`.

| Variant | Promise broken | Old files red | Golden red |
|---|---|---|---|
| original | – | 0 | 0 |
| bug-13 | Go: external `pkg_test` files keyed as the package they test | 0 | 0 |
| bug-14 | Python: `*_pb2_grpc.py` is a change, not generated | python-rules | MCP-144 |
| bug-15 | Java: `int a[]` loses a dimension in the signature | java-signature | MCP-508 |
| bug-16 | C#: `[RelayCommand]` members lose `generated-not-read` | 0 | 0 |

Blind round 3: golden 2 of 4, old 2 of 4, the same two; neither suite sees bugs 13 and 16.
Across all three rounds no bug was caught by the old files alone once the port was in.
Deleted on this evidence: go/python/java/csharp `-syntactic-index` (Java: `java-syntactic` and its
fixture), `-signature` and `-rules` (13 files). Kept for G4: `go-syntactic` and `python-syntactic`
(PR preview and editor paths).
