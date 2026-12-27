'use strict';
// Resolver interface over the syntax-only index, so Tier A plugs into the same tree,
// the same lazy expansion and the same caller-state logic as the language-server
// resolvers. No language server, no program, no disk.
//
// Its answers are bounded by the file set it was built from. A symbol with no callers
// in the PR reports `unknown`, never `resolved with zero callers` -- the difference
// matters, because "nothing calls this" and "nothing in the PR calls this" lead a
// reviewer to opposite conclusions.

const { CALLER_CODES } = require('./reason-codes');

/**
 * @param {any} idx
 * @param {{ isTestPath?: (file: string) => boolean, hints?: Map<string, any>, indexCode?: string, prFilesOnly?: boolean }} [options]
 *   `indexCode`: the code of the index's incomplete reason when the index gives no
 *   `incompleteCodes` of its own (the PR-files index: `index-incomplete`).
 *   `prFilesOnly`: the index holds only a pull request's own files, so callers may be missing
 *   also when some were found.
 */
function createSyntacticResolver(idx, { isTestPath = () => false, hints = new Map(), indexCode = CALLER_CODES.INDEX_INCOMPLETE, prFilesOnly = false } = {}) {
  // Cache: caller answers by target. Owner: this resolver, built for one PR preview and held
  // by the session as `resolverOverride` until another analysis replaces it. Key: target
  // file#position and whether tests were searched; the index and the hints are immutable,
  // so the file set (the preview's revision) is part of the owner's context, not the key.
  // A target the index cannot locate is not cached. Invalidation: `clear()`/`invalidate()`
  // empty it; nothing else is needed because the index never changes. Disposal: `dispose()`,
  // or garbage collection with the resolver.
  const cache = new Map();
  const stats = { incomingCalls: 0, cacheHits: 0, resolvedEmpty: 0, unknownTarget: 0 };

  // `complete: false` means the search did not finish: the symbol could not be located in
  // the index, or calls that may target it were skipped because their receiver could not be
  // resolved. Neither is the same answer as a search that found nothing.
  /** @returns {Promise<import('./caller-contract').CallerAnswer>} */
  async function incomingWithStatus(file, pos, withTests = true) {
    const key = `${withTests ? 'A' : 'P'}${file}#${pos}`;
    if (cache.has(key)) { stats.cacheHits++; return cache.get(key); }
    stats.incomingCalls++;

    // Changed-symbol positions come from the symbol collector, whose anchor for a
    // constructor (and some arrow forms) is not the one the index records. Trusting
    // the index alone silently skipped caller resolution for those symbols entirely.
    const sym = hints.get(`${file}#${pos}`) || idx.symbolAt(file, pos);
    if (!sym) { stats.unknownTarget++; return { callers: [], complete: false, reason: 'symbol not found in the PR index', codes: [CALLER_CODES.SYMBOL_NOT_FOUND] }; } // not cached: may resolve later

    const found = idx.callersOfWithStatus({ file, className: sym.className, name: sym.name, pos });
    const rows = found.callers
      .map((c) => ({
        label: c.label,
        file: c.file,
        pos: c.pos,
        test: isTestPath(c.file),
        sites: (c.callSites || []).length,
        callSites: c.callSites || [],
        via: c.via,
        ...(c.text ? { text: c.text } : {}),
      }))
      .filter((c) => withTests || !c.test);

    if (!rows.length) stats.resolvedEmpty++;
    // The index and hints are immutable, so an incomplete answer is as stable as a complete
    // one and is cached whole.
    const skipped = idx.unresolvedCallsTo({ name: sym.name });
    const reasons = [
      ...(found.incompleteReason ? [found.incompleteReason] : []),
      ...(skipped ? [`${skipped} call(s) named ${sym.name} on a receiver that could not be resolved`] : []),
    ];
    const codes = [
      ...(found.incompleteReason ? (Array.isArray(found.incompleteCodes) && found.incompleteCodes.length ? found.incompleteCodes : [indexCode]) : []),
      ...(skipped ? [CALLER_CODES.UNRESOLVED_RECEIVERS] : []),
    ];
    const answer = reasons.length
      ? { callers: rows, complete: false, reason: reasons.join('; '), codes }
      : { callers: rows, complete: true };
    cache.set(key, answer);
    return answer;
  }

  async function incoming(file, pos, withTests = true) {
    return (await incomingWithStatus(file, pos, withTests)).callers;
  }

  return {
    kind: 'syntactic-pr-files',
    incoming,
    incomingWithStatus,
    /** @returns {Promise<import('./caller-contract').CallerState>} */
    async callerState(file, pos, { isConstructor = false } = {}) {
      const { callers, ...coverage } = await incomingWithStatus(file, pos);
      // Outside a checkout a caller may be in a file the PR does not touch, so a finished
      // search of the PR files is still an incomplete one: neither "nothing calls this" nor
      // "these are all its callers" can be said.
      const scoped = coverage.complete && (prFilesOnly || !callers.length)
        ? { complete: false, reason: 'pr-files-only', codes: [CALLER_CODES.PR_FILES_ONLY] } : coverage;
      if (callers.length) return { state: 'resolved', callers, ...scoped };
      return { state: isConstructor ? 'di' : 'unknown', callers: [], ...scoped };
    },
    stats: () => ({ ...stats, indexedFiles: idx.size }),
    invalidate() { cache.clear(); },
    clear() { cache.clear(); },
    dispose() { cache.clear(); },
  };
}

module.exports = { createSyntacticResolver };
