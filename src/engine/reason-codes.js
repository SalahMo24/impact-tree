// @ts-check
'use strict';
// The closed sets of reason codes (docs/GOLDEN_TESTS_PLAN.md, G-D4). Every incomplete answer
// carries its reason text for a reader and, beside it, one code per reason for a program:
// surfaces and agents decide on the code, never by parsing the text. A code outside these
// sets is a defect; a new reason gets a new code here in the same change. Codes follow the
// reasons: an answer that carries a scope note with `complete: true` (find_references in
// TypeScript: `references-ts-programs-only`) carries that note's code too.
//
// `unclassified` is the one transitional code: an answer from an editor-only producer
// (callers-from-hierarchy, the languages' editor extras) that does not set its codes yet.
// Headless analyses (CLI, MCP) never give it.

/** Why a caller search is incomplete (`callersIncompleteCodes`, MCP `reasonCodes`). */
const CALLER_CODES = Object.freeze({
  /** A language-service query threw; callers may be missing. */
  QUERY_FAILED: 'query-failed',
  /** The file is in no analysed program, so nothing was searched. */
  NOT_IN_PROGRAM: 'not-in-program',
  /** Used as a value (passed, registered), never called directly. */
  REFERENCED_AS_VALUE: 'referenced-as-value',
  /** A command bus handler's command could not be traced to its senders. */
  COMMAND_LOOKUP_FAILED: 'command-lookup-failed',
  /** The syntax index does not hold the function. */
  SYMBOL_NOT_FOUND: 'symbol-not-found',
  /** A syntax-only index of a language (Go, Python, Java, C#): a lower bound by scope. */
  SYNTAX_ONLY: 'syntax-only',
  /** A call through an interface, a base or an override may reach it; not followed. */
  DISPATCH_NOT_FOLLOWED: 'dispatch-not-followed',
  /** Generated, partial or markup (Razor/XAML, attributes, annotation processing) code is not read. */
  GENERATED_NOT_READ: 'generated-not-read',
  /** Calls the language makes implicitly (a base constructor, a protocol method, a factory, deconstruction) are not listed. */
  IMPLICIT_CALLS_NOT_LISTED: 'implicit-calls-not-listed',
  /** Files that were not indexed (too large, unreadable, an inactive `#if` branch) may hold calls. */
  FILES_NOT_INDEXED: 'files-not-indexed',
  /** A call matches several declarations (overloads, build-tag variants) and is listed for each. */
  AMBIGUOUS_MATCH: 'ambiguous-match',
  /** The PR-files index said its search was incomplete. */
  INDEX_INCOMPLETE: 'index-incomplete',
  /** Calls with the same name on receivers the index could not resolve were skipped. */
  UNRESOLVED_RECEIVERS: 'unresolved-receivers',
  /** Only the PR's files were searched, so an empty answer proves nothing. */
  PR_FILES_ONLY: 'pr-files-only',
  /** Callers are not searched for this language here (no language server). */
  NOT_COMPUTED: 'not-computed',
  /** The caller search threw. */
  RESOLUTION_THREW: 'resolution-threw',
  /** Another answer of the same language put every answer of it in doubt. */
  LANGUAGE_WIDE: 'language-wide',
  /** A deleted function: its former callers are not searched. */
  DELETED_NOT_SEARCHED: 'deleted-not-searched',
  /** The caller search is still running. */
  PENDING: 'pending',
  /** Transitional: an editor-only producer that gives no code yet. */
  UNCLASSIFIED: 'unclassified',
});

/**
 * Why an impact path ends `unknown` or `budget`, or a walk is incomplete. A path that ends on
 * an incomplete caller answer carries that answer's `CALLER_CODES` instead.
 */
const WALK_CODES = Object.freeze({
  DEPTH_LIMIT: 'depth-limit',
  DEADLINE: 'deadline',
  NODE_LIMIT: 'node-limit',
  /** A caller (or top) query threw. */
  CALLER_QUERY_FAILED: 'caller-query-failed',
  /** Used as a value, and that use was not followed to a caller. */
  VALUE_USE_NOT_FOLLOWED: 'value-use-not-followed',
  /** A framework dispatches to it (C#: a MediatR handler); that edge is not followed. */
  FRAMEWORK_DISPATCH: 'framework-dispatch',
  /** Declared as an argument of a call (`memo(function X() {…})`); the wrapper's result is not followed. */
  WRAPPED_CALL: 'wrapped-call',
  /** A DI container builds the class. */
  DI_CONTAINER: 'di-container',
  /** Code at a module's top level runs when the module loads. */
  MODULE_LEVEL: 'module-level',
  /** A syntax-only index found no caller within its scope. */
  SYNTAX_ONLY_LOWER_BOUND: 'syntax-only-lower-bound',
  /** Entry points of this language are not recognised. */
  NO_ENTRY_RULES: 'no-entry-rules',
  /** A card member has no impact paths (deleted, or not walked). */
  NOT_WALKED: 'not-walked',
});

/** Why an MCP location answer (callers_of, find_references, impact_paths) is incomplete. */
const LOCATION_CODES = Object.freeze({
  /** No analysis of the file's language is loaded for this PR. */
  NO_ANALYSIS_LOADED: 'no-analysis-loaded',
  /** The file is in no analysed TypeScript program. */
  NOT_IN_ANALYSED_PROGRAM: 'not-in-analysed-program',
  /** A syntax-only index: callers are a lower bound. */
  SYNTAX_ONLY_INDEX: 'syntax-only-index',
  /** The index records call sites only, not other references. */
  REFERENCES_CALL_SITES_ONLY: 'references-call-sites-only',
  /** A references query failed. */
  REFERENCES_QUERY_FAILED: 'references-query-failed',
  /** find_references searched the analysed TypeScript programs only (a scope note). */
  REFERENCES_TS_PROGRAMS_ONLY: 'references-ts-programs-only',
  /** check_evidence: the line is past the end of the file. */
  LINE_PAST_END: 'line-past-end',
  /** search_code stopped at its cap. */
  SEARCH_CAPPED: 'search-capped',
});

/** Why an MCP tool call is refused (`structuredContent.error.code`). */
const ERROR_CODES = Object.freeze({
  /** No repository: start inside one or call select_repository. */
  NO_REPOSITORY: 'no-repository',
  /** Several repositories could be meant: call select_repository. */
  REPOSITORY_AMBIGUOUS: 'repository-ambiguous',
  /** The extension's code changed after this server started: restart it. */
  SERVER_OUTDATED: 'server-outdated',
  /** The review moved (a new head or editor base): call list_cards again for the new ids. */
  REVIEW_MOVED: 'review-moved',
  /** A submission stamped for another review than the one the editor shows. */
  REVIEW_MISMATCH: 'review-mismatch',
  /** A defect in the server (logged); not an outcome an agent can act on. */
  INTERNAL: 'internal',
  /** The analysis could not run (a base that does not exist, git failing). */
  ANALYSIS_FAILED: 'analysis-failed',
  /** An id that is not in list_cards. */
  UNKNOWN_ID: 'unknown-id',
  /** An argument with a value the tool cannot use (not a repository-relative path, a line past the end, …). */
  BAD_ARGUMENT: 'bad-argument',
  /** A file that does not exist at the side asked for. */
  FILE_NOT_FOUND: 'file-not-found',
  /** The name is not on the line given. */
  NAME_NOT_ON_LINE: 'name-not-on-line',
  /** A submission that fails its checks. */
  SUBMISSION_REJECTED: 'submission-rejected',
  /** The editor refused a submission. */
  EDITOR_REJECTED: 'editor-rejected',
});

/**
 * Why an analysis run failed: the `code` of the error it rejects with, where the failure is a
 * known outcome and not a bug. Error reports send it (`failureCodeOf`), so a code never holds
 * anything from the repository. Upper case, as the codes of node's own errors.
 */
const FAILURE_CODES = Object.freeze({
  /** The base branch or revision is not in this clone. */
  BASE_UNRESOLVED: 'BASE_UNRESOLVED',
  /** No remote to read the base branch from: an ambiguous choice or a bad setting. */
  BASE_REMOTE_UNRESOLVED: 'BASE_REMOTE_UNRESOLVED',
  /** The base and the head share no commit, or GitHub named none. */
  NO_MERGE_BASE: 'NO_MERGE_BASE',
  /** Checkpoint mode without a usable checkpoint. */
  NO_CHECKPOINT: 'NO_CHECKPOINT',
  /** A git command failed or timed out. */
  GIT_FAILED: 'GIT_FAILED',
  /** The pull request moved while its files were loading. */
  PR_CHANGED: 'PR_CHANGED',
  /** The pull request belongs to another repository than the GitHub remote. */
  PR_OTHER_REPOSITORY: 'PR_OTHER_REPOSITORY',
  /** No TypeScript compiler could be loaded. */
  TYPESCRIPT_UNAVAILABLE: 'TYPESCRIPT_UNAVAILABLE',
  /** A GitHub request without a session. */
  NOT_SIGNED_IN: 'NOT_SIGNED_IN',
  /** The editor has no global `fetch`. */
  NO_FETCH: 'NO_FETCH',
  /** Every other failure. */
  UNCLASSIFIED: 'UNCLASSIFIED',
});

/** Codes of node's system errors that say why a run failed. */
const SYSTEM_CODES = Object.freeze(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'EMFILE', 'ENFILE', 'ENOSPC', 'ENOMEM', 'EAGAIN', 'E2BIG', 'ETIMEDOUT']);

/** @type {Set<unknown>} */
const FAILURE_SET = new Set([...Object.values(FAILURE_CODES), ...SYSTEM_CODES]);

/**
 * The code of a failure, closed: one of `FAILURE_CODES` or `SYSTEM_CODES`, whatever the
 * error carries. A failed `execFile` of git has its exit status as `code` and is told by its `cmd`.
 * @param {unknown} error
 * @returns {string}
 */
function failureCodeOf(error) {
  const e = /** @type {{ code?: unknown, cmd?: unknown }} */ (error && typeof error === 'object' ? error : {});
  if (typeof e.code === 'string' && FAILURE_SET.has(e.code)) return e.code;
  if (typeof e.cmd === 'string' && /^git\s/.test(e.cmd)) return FAILURE_CODES.GIT_FAILED;
  return FAILURE_CODES.UNCLASSIFIED;
}

/**
 * An error that carries its `FAILURE_CODES` code.
 * @param {string} code @param {string} message @param {ErrorOptions} [options]
 * @returns {Error & { code: string }}
 */
function failure(code, message, options) {
  const error = Object.assign(new Error(message, options), { code });
  Error.captureStackTrace(error, failure);     // the stack starts where it failed, not here
  return error;
}

/** @type {Set<string>} */
const CALLER_SET = new Set(Object.values(CALLER_CODES));

/**
 * The caller codes of an answer, closed: an incomplete answer with no code from its producer
 * gets `unclassified`; a complete one gets none.
 * @param {{ complete?: boolean, codes?: string[] }} answer
 * @returns {string[]}
 */
function callerCodesOf(answer) {
  if (answer.complete === true) return [];
  const codes = (answer.codes || []).filter((c) => CALLER_SET.has(c));
  return codes.length ? [...new Set(codes)] : [CALLER_CODES.UNCLASSIFIED];
}

module.exports = { CALLER_CODES, WALK_CODES, LOCATION_CODES, ERROR_CODES, FAILURE_CODES, callerCodesOf, failureCodeOf, failure };
