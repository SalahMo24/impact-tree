// @ts-check
'use strict';
// The caller resolver of a unit whose callers are not computed: a language analysed from
// its text alone, where there is no language server (Go in the CLI and the no-checkout
// preview, S3, until S4; Python's before A8; docs/MULTI_LANGUAGE_PLAN.md). Its changed functions and their kinds are
// known; who calls them is not searched at all. Every answer says so (CODING_STYLE §1):
// `callerState` is `'unknown'` and incomplete with the reason, the state TypeScript's
// preview gives a function whose callers it cannot see, so nothing reads as "no callers",
// "uncovered" or a blast radius of zero.

const { CALLER_CODES } = require('./reason-codes');

/** The words every not-computed reason starts with (surfaces read the code `not-computed`). */
const NOT_COMPUTED = 'not computed';

/**
 * @param {string} language Display name ("Python").
 * @returns {string} The reason a reviewer reads after "callers ".
 */
const notComputedReason = (language) => `${NOT_COMPUTED}: ${language} callers need its language server; open the repository in the editor to find them`;

/**
 * A resolver that searches nothing. `callersNotComputed` carries the reason, so the
 * pipeline marks blast radii as not computed rather than counting zero callers.
 * @param {string} reason From `notComputedReason`.
 */
function createNotComputedResolver(reason) {
  const codes = [CALLER_CODES.NOT_COMPUTED];
  return Object.freeze({
    callersNotComputed: reason,
    callerState: async () => ({ state: /** @type {'unknown'} */ ('unknown'), callers: [], complete: false, reason, codes }),
    incoming: async () => [],
    incomingWithStatus: async () => ({ callers: [], complete: false, reason, codes }),
    stats: () => ({}),
  });
}

module.exports = { createNotComputedResolver, notComputedReason };
