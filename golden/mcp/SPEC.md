# MCP server: what it promises (golden area `mcp`)

The promises the golden scenarios in `scenarios.js` prove, for `node src/cli.js mcp` started by an
agent as its own process, headless (no editor connected). Seeded from the tools' own descriptions
and schemas (what an agent reads), `--help`, and `docs/CODING_STYLE.md` §1. A requirement is added
here in the same change as its first scenario row.

Ids (change ids, card ids) are opaque: scenarios take them from `list_cards`, never build them.

## Process

- **R-MCP-1** `--help` prints the usage and exits 0; nothing is analysed.
- **R-MCP-2** A malformed option (`--deadline-ms` outside 1..600000 or not an integer, an option
  missing its value) exits 1 before serving.
- **R-MCP-3** `initialize` answers with serverInfo name `impact-tree`; a tool that does not exist is
  an error; `tools/list` lists exactly
  list_cards, get_card, get_change, callers_of, find_references, impact_paths, validate_cards,
  check_evidence, get_source, list_files, search_code, submit_cards, submit_callers,
  select_repository. Only submit_cards and submit_callers are not read-only; none is destructive.
- **R-MCP-4** Closing the server's input, or SIGTERM, ends it with exit code 0.
- **R-MCP-5** The repository is `--repo`, else the git top folder of the start folder (a subfolder
  works). Started outside any repository, the server still lists its tools and every tool call is
  an error that says to start inside a git repository or call select_repository.
- **R-MCP-6** select_repository names the repository to analyse; a relative path is refused.
- **R-MCP-7** A base that does not exist makes every tool call an error naming the base; the server
  keeps serving and exits 0 when its input closes.
- **R-MCP-8** No output (stdout, stderr, tool answers) contains a token from the environment.
- **R-MCP-9** A refusal the server makes is an error result whose structuredContent is
  `{ error: { code, message } }`, `code` from the closed set below. Refusals the MCP SDK makes
  from a tool's schema (R-MCP-52) carry no code: rows assert the argument they name.

## Facts about the pull request (the head against `--base`)

- **R-MCP-10** list_cards: `pr.base` is the base asked for, `pr.changed` counts the changed
  functions (deleted ones included), `review.head`/`review.base` are the head and base commits,
  `review.matchesEditor` is null without an editor. Changes that call each other share a card;
  unrelated ones are on separate cards. With `detail: true` each card lists its members (id, label,
  file, change kinds) and its entry points.
- **R-MCP-11** Change kinds: an added optional parameter is `optional-param`, a body-only edit is
  `body`, a new function is `added: true`, a deleted function is `deleted`.
- **R-MCP-12** get_change gives a changed function's base and head signatures, its callers with
  their call-site state (`updated-at-call`: the call line changed; `unchanged`: it did not;
  `changed-elsewhere`: the caller changed, but not at the call), test callers marked `test: true`,
  the tests that reach it, and `complete: true` when the caller list is complete.
- **R-MCP-13** A deleted function: `deleted: true`, `complete: false` with a reason (its former
  callers are not searched).
- **R-MCP-14** Impact paths end at entry points: an Express-style `app.post('/orders', …)` route is
  an `http` entry named `POST /orders`; a caller chain with no entry point ends `top-unidentified`.
- **R-MCP-15** Uncommitted edits in the working tree are analysed with the branch, and `limits`
  says so.
- **R-MCP-16** get_card / get_change with an unknown id is an error naming the id.

## Facts about any function

- **R-MCP-20** callers_of works for unchanged functions too: TypeScript callers are complete
  (`complete: true`).
- **R-MCP-21** find_references lists every reference (imports included) with its line text;
  `referencesAreCallSitesOnly: false` for TypeScript.
- **R-MCP-22** impact_paths walks from any function to its entry points.
- **R-MCP-23** A file no language claims gets no answer: `complete: false`, no callers, and a reason.
  A TypeScript declaration file is answered by the TypeScript analysis.
- **R-MCP-24** The location is refused (an error) when the path is not repository-relative (absolute,
  or with a `..` segment anywhere), the file
  does not exist at the head, the line is past the end of the file, or the name is not on that line.

- **R-MCP-25** Every answer that carries `reasons` carries `reasonCodes` beside them: the codes of
  those reasons, from the closed sets below, `[]` when there is none (a scope note on a complete
  answer has its code too). The text of a reason is not a promise. A headless TypeScript answer never gives `unclassified`.

## Go, Python, Java and C# without an editor (`language-scenarios.js`)

Headless, these languages are read by syntax-only indexes: every caller answer is a lower bound.

- **R-MCP-60** callers_of lists the callers the language's own rules resolve (imports and their
  aliases, typed receivers, constructors, overloads by argument count, partial classes, top-level
  code), each with its call lines, test callers `test: true`; a look-alike elsewhere (a shadowing
  local, another package or namespace, a string or comment) is not a caller. The answer is
  `complete: false` with `syntax-only-index` (Go, Python, Java: also `syntax-only`).
- **R-MCP-61** A call the index cannot follow is named by its code, beside any callers it found:
  a value use `referenced-as-value`; an interface, override or property `dispatch-not-followed`;
  a call matching several declarations (build-tag variants, overloads) `ambiguous-match`, listed
  for each; untyped receivers `unresolved-receivers`; calls the language makes itself (protocol
  methods, factories, implicit `super()`) `implicit-calls-not-listed`; generated members (Lombok)
  `generated-not-read`; an inactive `#if` branch `files-not-indexed`.
- **R-MCP-62** find_references lists call sites only: `referencesAreCallSitesOnly: true` with
  `references-call-sites-only`.
- **R-MCP-63** Impact paths end at the language's entry points: Go `func main` (`main`, named by
  its package folder) and `mux.HandleFunc` routes, Python route decorators, C# controller actions
  (`http`); C# top-level statements end `top-unidentified` (`app-start`). Java has no entry rules:
  the walk says `no-entry-rules`.
- **R-MCP-64** Change kinds: `body`, `required-param`, `optional-param`, `param-removed`,
  `type-changed` (Go receiver `T` to `*T`, variadic, `ref`/`out`, `params`), `return-changed`,
  `new-throw` (a Python `raise`, a Java `throws`), `access-changed` (narrowed, or `static`
  removed), `async-changed`, C# `default-changed`; a new function is `body`, a removed one
  `deleted`. Widening access, removing `virtual`, a Python default value and a respelled
  annotation (`Optional[int]` / `int | None`) are no kind of their own; a doc-comment-only edit is
  no change.
- **R-MCP-65** Files a language leaves out are never changes: generated (Go `.pb.go` and the
  `Code generated … DO NOT EDIT.` header, Python `_pb2.py`, Java `build/generated-sources`, C#
  `.g.cs` and `.Designer.cs`), vendored or test data (Go `vendor/`, `testdata/`), virtualenvs, C#
  `obj/`. Generated files are still read for calls. Tests follow each language's convention
  (`_test.go`, `test_*.py` and `conftest.py`, `src/test/`, a `*.Tests` project).
- **R-MCP-66** get_change gives a changed function's base and head signatures, kinds, callers
  with their call state, and the tests that reach it.

## Checks and write-back without an editor

- **R-MCP-30** check_evidence: `ok: true` when the line or a neighbour (±1) calls the callee, else
  `ok: false`; a line past the end of the file is `ok: false, complete: false` (not a quiet no); a
  callee that is not an identifier is refused.
- **R-MCP-31** validate_cards: every change id exactly once; a card with no members, a change in no
  card, a change in two cards and an unknown id are each an error; `ok: true` with no errors for a
  correct set. Nothing is saved.
- **R-MCP-32** submit_cards / submit_callers without an editor: a correct submission answers
  `stored: false` with the reason that no editor is connected; an incorrect one is an error
  listing what to fix (for submit_callers, a caller line that does not mention the function).

## Code access

- **R-MCP-40** get_source returns numbered lines of the head (default) or base; at most 400 lines
  per call (`more: true` when the file goes on); a file missing at that side, or a start line past
  the end, is an error.
- **R-MCP-41** list_files lists head paths under a prefix, sorted.
- **R-MCP-42** search_code finds a fixed string at the head: at most 200 matching lines; at 200 it is
  `complete: true`, past 200 `complete: false` with a reason to narrow the search.

## Paging and size (stated in the schemas)

- **R-MCP-50** `pageSize` is 1..200 and `page` 1..100000; outside is an error. A page answers
  `page`, `pageSize`, `total`, `pages`; a page past the end is empty with the same `total`.
- **R-MCP-51** An answer stays under 40,000 characters: a page that would exceed it is shrunk, and
  `note` says the page size was reduced.
- **R-MCP-52** Arguments a schema does not name, a missing required argument, and a value of the
  wrong type or range (line 0, a fractional or text line, a side other than head or base) are
  refused, naming the argument.

## Closed code sets (`src/engine/reason-codes.js`)

- Caller search (get_change, callers_of, find_references, impact path ends): `query-failed`,
  `not-in-program`, `referenced-as-value`, `command-lookup-failed`, `symbol-not-found`,
  `syntax-only`, `index-incomplete`, `unresolved-receivers`, `pr-files-only`, `not-computed`,
  `dispatch-not-followed`, `generated-not-read`, `implicit-calls-not-listed`,
  `files-not-indexed`, `ambiguous-match`,
  `resolution-threw`, `language-wide`, `deleted-not-searched`, `pending`, and `unclassified`
  (transitional: an editor-only producer with no code yet; never headless).
- Impact walk (impact path ends `codes`, `incompleteCodes`, card `reasonCodes`): `depth-limit`,
  `deadline`, `node-limit`, `caller-query-failed`, `value-use-not-followed`,
  `framework-dispatch`, `wrapped-call`, `di-container`, `module-level`,
  `syntax-only-lower-bound`, `no-entry-rules`, `not-walked`.
- Location and code access: `no-analysis-loaded`, `not-in-analysed-program`,
  `syntax-only-index`, `references-call-sites-only`, `references-query-failed`,
  `references-ts-programs-only`, `line-past-end`, `search-capped`.
- Errors: `no-repository`, `repository-ambiguous`, `analysis-failed`, `unknown-id`,
  `bad-argument`, `file-not-found`, `name-not-on-line`, `submission-rejected`,
  `editor-rejected`, `review-moved`, `review-mismatch`, `server-outdated`, `internal`.

## Open choices (decide before rows pin them)

- get_source `totalLines` of a file ending in a newline counts the empty last line (a 450-line file
  reports 451). Rows do not assert `totalLines` until this is decided.
- `limits` (analysis-wide notes on list_cards) are free text without codes; rows assert a hint.
