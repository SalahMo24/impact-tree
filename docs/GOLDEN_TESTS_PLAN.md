# Part G: golden tests (plan for review, v2)

Source: the `golden-tests` skill in s2stack (`skills/golden-tests/`). Status: draft, nothing built.
v2 folds in an independent review (Fable, 2026-12-05): MCP pilot, deletion per phase, corrected
boundaries, a 90 s budget.

Out of scope here: auditing the current test files one by one. Each phase maps only its own area's
old files (to know what it may delete) and deletes the replaced ones (the skill's migration order);
there is no big audit up front.

**The code is the source of truth, not the old tests.** What an area's rows cover comes from
auditing the area's code paths, never from porting the old test cases (rule below, under Spec).

## Where we are

- `test/`: 166 `*.test.js` files, ~2,700 cases, ~54k lines, against ~56k lines of `src/`.
  Nearly all import internals; `test/extension-env.js` swaps our own modules through `Module._load`.
  Under the skill these are **development tests** from G0 on: they keep running until a golden area
  replaces them, and are deleted in that area's PR.
- Reusable: `test/fixture-repo.js` (repos built from literals, cached per content hash),
  `test/mcp-child.js` (MCP server as a child process). `check:baseline` and the preview goldens stay
  local evidence tools (whole-output diffs, local repos), not CI.
- Facts the plan rests on:
  - The CLI and MCP server never reach GitHub or `analyze-remote`. GitHub is reached only from the
    extension, signed in through `vscode.authentication` (`src/github/github.js:179`); PR preview only
    through `src/session/pr-actions.js`.
  - No language server is spawned by us. The extension asks VS Code (`prepareCallHierarchy`,
    `provideIncomingCalls`, `executeDocumentSymbolProvider`, `src/session/services-vscode.js`); the CLI
    and MCP use the TypeScript language service plus syntax-only indexes for Go, Python, Java, C#.
  - CLI `--json` is a dump of the internal result (31 keys, absolute paths, timings); failures are free
    text with exit 1 and no JSON; numeric flags are unvalidated (`src/cli.js:55-64`).
  - MCP tools already have curated shapes, validated inputs and stated limits (`src/mcp/tools.js`).
  - Reasons are sentences the code parses back (`src/engine/resolver-not-computed.js:20, 44`).

## What the golden suite drives

| Entry point | How the harness drives it | Boundaries faked (rule 3) |
|---|---|---|
| MCP server `node src/cli.js mcp` | one child process per fixture repo, real MCP client over stdio, many rows per session | none (git real) |
| CLI `node src/cli.js … --json` | spawned per invocation, rows grouped per repo + invocation | none (git real) |
| Extension `activate()` (package `main`) | required with `vscode` provided as a stub package on the resolve path | VS Code host (incl. recorded language-provider answers), GitHub via the host's auth + a scripted local API server, PostHog |

Never faked: our own analysers, providers, session or views; no `Module._load` or `require.cache`
tricks in `golden/`. git is real on throwaway repos; a fake `git` on `PATH` only for rows that need a
broken git.

## Layout and harness

```
golden/
  harness/   mcp.js, cli.js, repos.js (one fixture repo per language, built once per content hash,
             shared read-only; clone only for rows that mutate), leaks.js, table.js (row runner);
             later vscode-host/ (stub package), github.js, posthog.js (scripted servers)
  <area>/    SPEC.md, scenarios.js (data rows), <area>.golden.test.js
  fixtures/  recorded payloads (language-provider answers, GitHub) + PROVENANCE.md
```

- Rows: `{ id, name, requirement, given, when, then }`; `then` = promised fields only (rule 7).
- Every row: leak scan over all captured output (rule 12); scripted servers report harness errors;
  observers are finite.
- Runner: `node:test` through `test/run.js`, tier `golden`, `npm run golden`, part of `npm run check`.
- **Budget: 90 s or less** for the whole golden tier (today's `npm run check` is ~1 min; a fixture-repo
  `--json --impact` run is ~1.4 s). Short deadlines through existing knobs (`--impact-deadline-ms`).
- **Ratchet from G0:** `checkCoverage` in `test/suite.js` refuses a new SUITE entry outside `golden/`,
  so the old suite only shrinks.
- **Lint (rule 1):** add `golden/` to `npm run lint` and the `// @ts-check` enrolment. A
  `no-restricted-syntax` rule for `golden/**` refuses `require` of paths outside `golden/harness` and
  `golden/fixtures`, non-literal `require`, `require.resolve`, `createRequire`, `import()`. One allowed
  `require` of `src/extension.js`, in the harness; CLI and MCP are spawned, never required.

## Spec

- `golden/<area>/SPEC.md` with `R-<AREA>-n`. A requirement line is added in the same PR as its first
  row; no spec written ahead of rows.
- Seed from text that is already a promise: MCP tool descriptions and schemas, `--help`,
  `docs/CODING_STYLE.md` §1.
- **Rows come from the code.** Before writing an area's rows, audit the code behind its entry
  point and list its paths: branches, lists and tables (name sets, attribute sets, rules),
  outcomes, limits and codes. Each path gets one of: a row; a proposal to narrow it to what is
  useful or to a better design (an owner decision, product change in its own PR); or a note that
  it is unreachable from the entry point. Subagent briefs say "read `src/…` and enumerate its
  paths", never "port `test/…`".
- **Old tests are not the reference.** They decide only what an area may delete, and they are the
  "old" side of the strength gate. Why: in G2 (#161) rows ported from old cases inherited their
  blind spots; a blind gate round found two bugs neither suite saw (a C# attribute list no test
  exercised, Go external test packages only checked through an import).
- Open choices are listed only when they block the current PR; you decide them before rows are written.

## Strength gate, sized for this repo

- Harness reads `IMPACT_TREE_IMPL=<dir>`: one worktree (`npm run setup` links `node_modules`), each
  variant applied as a patch in turn.
- Seeded bugs from a separate agent that never sees the tests. Full gate (10–15 bugs) on the pilot,
  5–8 per later area.
- Rename refactor as in the skill. The spec-valid rewrite is an **output-layer rewrite** (reorder
  lists, add fields, reword sentences, change the temp root), not a rewrite of the analyser.
- Run validity checked per the skill (every file reported, no crash counted as a pass).

## Phases (each its own PR; each deletes what it replaces)

| Phase | Content | Done when |
|---|---|---|
| G0 | MCP + CLI harness, repos, leak scan, lint rule, ratchet, docs (`commands.md`, working agreements: rule 2 for new work) | one smoke row each passes in CI; lint rejects an internal import; ratchet refuses a new SUITE entry |
| G1 pilot | MCP on the TypeScript fixture: every tool's outcomes, paging and stated limits (rule 9), the closed reason enum at the engine source (G-D4) | strength gate passes; replaced old files deleted; run time recorded |
| G2 | Go, Python, Java, C# through MCP (`callers_of`, `impact_paths`, `find_references` per language) | gate (5–8 bugs) passes; language-analysis files replaced are deleted |
| G3 | thin CLI area, after the CLI contract decision (G-D5) | same |
| G4 (started: pull request review, 2026-12-25, `golden/pr-review/`; what the review tree says, 2026-12-27, `golden/review-tree/`) | extension: commands, views, webview text and messages, GitHub (scripted server), PR preview, telemetry; plus 5–10 real-editor rows via `drive.js` run on a schedule as a fidelity check of the host fake | same; any view-model tests too costly to replace stay as a frozen, ratcheted residue |
| end | CI runs `golden` plus whatever frozen residue G4 leaves | lint rule final |

## Decisions for you

- **G-D1 entry points.** MCP, CLI and `activate()` with a stubbed `vscode` package, as above. The
  host fake asserts only visible text (labels, descriptions, contextValue, webview text and messages),
  never HTML. OK?
- **G-D2 language answers in the extension.** Recorded from real gopls/pyright/jdtls/C# per fixture,
  served by the host fake, with PROVENANCE; the existing oracles become the scheduled re-record-and-diff
  job. OK?
- **G-D3 GitHub API URL.** An environment variable (or machine-scoped setting), never workspace scope,
  so a repository cannot redirect the token; named as a test seam, like `IMPACT_TREE_POSTHOG_HOST`.
  Real GitHub Enterprise support (remotes beyond github.com) stays a separate item. OK?
- **G-D4 reason codes.** One closed enum at the engine source, added in G1, shared by CLI, MCP and
  views; text unchanged beside it. OK?
- **G-D5 CLI contract.** Proposal: the text output is not contract; `--json` promises a named subset
  (reusing MCP shapes), errors print `{ error: { code, message } }` under `--json`, exit codes 0 / 1
  failure / 2 usage, numeric flags validated. Decide before G3.
- **G-D6 MCP bridge to the editor.** MCP rows headless only, or one combined row through the
  extension in G4? Proposal: headless, plus one combined row in G4.
- **G-D7 CI.** Both suites run until each area's deletion; the ratchet keeps the old one shrinking.

## Status (2026-12-05)

- **G0 done:** `golden/harness/` (process start, repositories from literals, matcher, leak scan),
  tier `golden` and `npm run golden`, the DEVELOPMENT_FILES ratchet in `test/suite.js`, the
  `eslint-local/golden-imports.js` lint rule, agent docs updated.
- **G1 pilot done (headless):** `golden/mcp/` with 90 rows over 10 sessions, ~12 s. Strength gate
  in `golden/mcp/GATE.md`: golden 11/12 kills (12th unobservable), old tests 4/12; refactor and
  rewrite 0 golden failures (old: 2 and 10). Deleted `test/mcp-checkout.test.js` and 14 tests of
  `test/mcp-server.test.js`.
- **G-D4 done for headless answers (2026-12-05):** `src/engine/reason-codes.js` holds the closed
  sets. Producers set codes beside the unchanged text (TypeScript resolver, syntax indexes via
  `indexCode`, not-computed, analyze, remote analyze, the impact walk); MCP answers carry
  `reasonCodes`, refusals carry `structuredContent.error.code`; the CLI and the tree read codes for
  not-computed and syntax-only. 95 golden rows (TypeScript and a Python fixture) pin codes, never reason text.
- **Triage of the old suite** (Haiku, by required modules): MCP-surfaced 42 files / 12k lines (most
  are per-language analysis: G2), CLI 20 / 2.7k, extension 98 / 28k, dev tools 7 / 0.6k.
- **Next in the MCP area:** a scripted editor-bridge process (lock file + socket, the protocol in
  `src/mcp/bridge-protocol.js`) to replace the remaining editor tests of `test/mcp-server.test.js`;
  then G2.

- **G2 done for MCP-visible language analysis (2026-12-05):** `golden/mcp/languages/` (Go,
  Python, Java, C#), 115 rows, R-MCP-60..66; three gate rounds in `golden/mcp/GATE.md`. Deleted
  13 old files (index, signature, rules per language). Not covered: the languages' editor paths
  (editor-extras, warm-up, review identity, call hierarchy) and the PR preview: G4.

### Narrowing pass (2026-12-05)

Paths the MCP golden suite could not reach, sorted by rule 8 / rule 13:
- **Unreachable outcomes, removed:** `get_source`/`list_files`/`search_code` "not available in this
  mode" (the server always has a code source; now an internal invariant, not an agent outcome) and
  `get_change.retryPending` (only the editor's session retries callers; never set in the server).
- **Not a cardinality problem:** seeded bug-08 (`callersComplete !== false`) is an equivalent change:
  the field is a documented boolean set on every searched change.
- **Reachable, needs harness:** the editor bridge (scripted editor process), the supervisor (a copy of
  the extension, killing the child, editing its files), Go/C#/seams/merge hints/mirrors (fixtures, G2).
- **Open outcomes to narrow (G-D4), its own change:** ~120 free-text sites (≈40 caller-search
  reasons, ≈48 limits/warnings, 26 tool-argument errors, impact-walk reasons), three of which the
  code parses back by text. Proposal: a closed `code` at each source (families: caller search,
  impact walk, limits, tool arguments), text kept beside it; readers switch from text to code.

### Reason codes: left open (2026-12-05)

- Editor-only producers (callers-from-hierarchy, the languages' editor extras, C# provider) give no
  code yet: their answers read `unclassified`. Close them in G2/G4 with their rows.
- Still read by text, until those producers have codes: the tree's "timed out / not ready"
  regex, `INCOMPLETE_REASON_TEXT`, and its not-computed / syntax-only tests for an `unclassified`
  answer (tree-row-models.js); the language-wide merge's text check (analyze.js, beside the code).
- Reviewed independently (2026-12-05): its three must-fix findings (C# coded `syntax-only` for
  every reason, editor C# not-computed text, `unclassified` in headless Go/Python/Java walks) are
  fixed with one code per reason from each syntax index. The baseline after the fix: CLI, only
  `callersIncompleteCodes` added (no line removed); previews, identical once code fields are left out.
- The CLI baseline and the preview goldens were re-recorded with the code fields (2026-12-05);
  the old outputs are kept beside them, and `check:baseline` reports `same`.
- `limits` notes (list_cards) have no codes; they are notes, not answers an agent branches on.
