// @ts-check
'use strict';
// The answer every caller resolver gives: the TypeScript language service, the editor's
// call hierarchy, the syntactic PR index and the module-caller wrapper. Contracts, each
// adapter implementing them its own way, plus the one reading of a failed search
// (`searchFailedWithoutCallers`) that both analyses apply.

/**
 * One function or method that calls the queried symbol.
 * @typedef {object} CallerRow
 * @property {string} label Display name, such as `Class.method`.
 * @property {string} file Absolute path of the file holding the caller.
 * @property {number} pos UTF-16 offset of the caller's name in `file`.
 * @property {boolean} test Whether `file` is a test file.
 * @property {number} sites How many call sites `callSites` holds.
 * @property {Array<{start: number, end: number}>} callSites UTF-16 offsets in `file`,
 *   end exclusive, of each call to the queried symbol.
 * @property {string} [via] Set when every call site reaches the symbol through dispatch, not
 *   by a direct call: `'interface'` (a call written on an interface member it implements) or
 *   `'override'` (on a base method it overrides) — a may-call (C-D5). A row reached both ways
 *   carries none. Labelled rows count wherever caller rows count.
 * @property {string} [text] With `via`: the same for a reader, such as "through IFoo".
 */

/**
 * Answer to `incomingWithStatus`. `complete: false` means the search did not finish for
 * its scope, so `callers` may be missing some or all callers; `reason` says why.
 * @typedef {object} CallerAnswer
 * @property {CallerRow[]} callers
 * @property {boolean} complete
 * @property {string} [reason] Present whenever `complete` is false.
 * @property {string[]} [codes] With `reason`: one code per reason, from `CALLER_CODES`
 *   (src/engine/reason-codes.js). A producer that gives none reads as `unclassified`.
 * @property {boolean} [retryable] True when the search did not finish because the language
 *   server did not answer in time or was not ready; the same query may succeed later.
 * @property {boolean} [emptyMayHideFailure] True when the language says an empty answer may
 *   hide a failed query (C#'s empty-answer guard), so no caller found is not evidence that
 *   none exists. Only on an incomplete answer.
 * @property {string} [notice] A review-level notice the language asks for with this answer
 *   (C#: its server missed callers the syntax index found, so its projects may not have
 *   loaded). Only on an incomplete answer; the engine adds each distinct one to the
 *   review's warnings once.
 * @property {string} [languageWide] With `notice`: a reason that puts every answer of this
 *   answer's language in the analysis in doubt (C#: its server missed callers or failed the
 *   load check, review S6). The engine makes the language's other answers incomplete with it.
 */

/**
 * Answer to `callerState`: the callers plus a verdict on what an empty or partial list means.
 * - `'resolved'`: at least one caller was found. It can still be incomplete.
 * - `'none'`: a finished search found no caller and no other use. Always complete.
 * - `'di'`: a constructor with no `new` site found, so a DI container is assumed to build
 *   it. Incomplete when the search covered only part of the code, as in a PR preview.
 * - `'unknown'`: no caller was found, and absence cannot be concluded. Always incomplete.
 * @typedef {object} CallerState
 * @property {'resolved'|'none'|'di'|'unknown'} state
 * @property {CallerRow[]} callers Empty unless `state` is `'resolved'`.
 * @property {boolean} complete
 * @property {string} [reason] Present whenever `complete` is false.
 * @property {string[]} [codes] As in CallerAnswer.
 * @property {boolean} [retryable] As in CallerAnswer.
 * @property {boolean} [emptyMayHideFailure] As in CallerAnswer.
 * @property {string} [notice] As in CallerAnswer.
 * @property {string} [languageWide] As in CallerAnswer.
 */

/**
 * A function that passes the queried symbol on without calling it, for the impact walk only
 * (`pathEdges`, src/engine/edges-jsx.js). Never a caller: never part of `incoming`,
 * `incomingWithStatus` or `callerState`. `pos` and `label` follow the call hierarchy's
 * convention for the function holding the use; `callSites` are the uses.
 * @typedef {CallerRow & { via: 'jsx-prop'|'returned-member', text: string }} PathEdgeRow
 *   `via`: how it is passed (`'jsx-prop'`: in a JSX attribute's value; `'returned-member'`:
 *   returned in an object literal by a named function whose caller uses it); `text`: the
 *   same for a reader, such as "passed as onClick to <Button>" or "returned by useX, used in
 *   handleNext".
 */

/**
 * Answer to a resolver's optional `pathEdges(file, pos)`. `complete: false` means some use
 * of the symbol is neither an edge nor an import or export (or the search failed), so the
 * walk records that end as unknown with `reason` while it follows `rows`.
 * @typedef {object} PathEdgesAnswer
 * @property {PathEdgeRow[]} rows
 * @property {boolean} complete
 * @property {string} [reason] Present whenever `complete` is false.
 * @property {string} [returnedBy] The named functions that return the symbol in an object
 *   literal (`return { f }`), comma-separated, when any does. With no rows and `complete`,
 *   every call site of them was followed and none uses it.
 */

/**
 * Whether a caller search failed and found no caller (C7 F1): the answer is `unknown` with
 * no caller, and either the resolver threw (`threw`), the server did not answer in time or
 * was still loading (`retryable`; in the editor it counts once its one caller retry gave
 * up or was skipped: `callerSearchFailedNow`),
 * or the language marked the empty answer as possibly hiding a failed query
 * (`emptyMayHideFailure`). An unknown answer for any other reason (a value use, a DI
 * construction, a property, a syntax-only scope, not computed) is not a failed search, and
 * an answer with callers never is. The tree counts such a change as needing attention.
 * @param {{ state: string, callers: unknown[], complete: boolean, retryable?: boolean, emptyMayHideFailure?: boolean }} cs
 * @param {{ threw?: boolean }} [options]
 * @returns {boolean}
 */
function searchFailedWithoutCallers(cs, { threw = false } = {}) {
  if (cs.state !== 'unknown' || cs.callers.length || cs.complete === true) return false;
  return threw || cs.retryable === true || cs.emptyMayHideFailure === true;
}

/**
 * Whether a change's caller search counts as failed now (review S1): the engine's
 * `callersSearchFailed`, unless the editor's one caller retry is still to ask it again
 * (`callerRetryPending`, set by the session until the retry gives up, is skipped or
 * answers). Where there is no retry (the CLI, the PR preview) the engine's flag is final.
 * Every reader (the tree's verdict, card facts, MCP) goes through this.
 * @param {{ callersSearchFailed?: boolean, callerRetryPending?: boolean }} change
 * @returns {boolean}
 */
const callerSearchFailedNow = (change) => change.callersSearchFailed === true && change.callerRetryPending !== true;

module.exports = { searchFailedWithoutCallers, callerSearchFailedNow };
