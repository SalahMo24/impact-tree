// @ts-check
'use strict';
// What the editor's resolver (src/session/resolver-vscode.js) adds for a TypeScript/JavaScript
// target to the callers the language server reports: the inheritance filter, command-bus
// (CQRS) edges, and users the server cannot see. The resolver keeps the cache, the
// analysis generation and the stats; these only decide what to add or remove.
//
// `edges-cqrs` is required when the extras are made, not at the top: tests stand in for
// it through the module cache before they create a resolver.
const { createInheritanceFilter } = require('../../engine/inheritance');
const { findUnseenUsers, unseenUsersReason, gitGrep } = require('../../engine/unseen-users');
const { makeGit } = require('../../engine/git');
const { isTestFile } = require('../../engine/diff');
const { realClock } = require('../../engine/clock');
const { readTextOfOffsets } = require('../../engine/textpos');
const { findValueUse } = require('../../engine/value-uses');
const { CALLER_CODES } = require('../../engine/reason-codes');
const { makeJsxEdges, referenceKindOfNode, nodeAt } = require('../../engine/edges-jsx');

// What the tree view maps to "passed around as a value" (src/views/changes/tree-row-models.js);
// the same spelling the CLI resolver and the Go, Python and Java extras use.
const VALUE_USE_REASON = 'referenced-as-value';
// The largest file read to place a reference. Unit: bytes. Owner: this module. A larger file
// leaves its references unplaced, and an unplaced reference counts as a use.
const MAX_FILE_BYTES = 2_000_000;

/**
 * How the reference at `offset` uses the name: `'declaration'` for an import or export, which
 * neither calls nor passes it on (`import { f }`, `import f`, `import * as f`, `export { f }`,
 * `export default f`), `'call'` for the callee of a call or `new` (`f()`, `a.f()`), and
 * `'other'` for any other use, or when it cannot be placed.
 * @param {any} ts The TypeScript compiler module.
 * @param {string} file Absolute path (picks the script kind by extension).
 * @param {string} text
 * @param {number} offset UTF-16 offset of the reference.
 * @returns {'declaration'|'call'|'other'}
 */
function referenceKindAt(ts, file, text, offset) {
  let sf;
  try { sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true); } catch { return 'other'; }
  return referenceKindOfNode(ts, nodeAt(sf, offset));
}

/**
 * @param {object} options See `LanguageProvider.editorCallers` (src/languages/types.js).
 * @param {any} options.ts The TypeScript compiler module (`any`: it is loaded dynamically, see
 *   ./load.js), or null; null turns off the command-bus
 *   edges and the unseen-users search (and the inheritance filter, which needs a parser).
 * @param {any} options.services The resolver's `VscodeServices` (`any`: that type lives in the
 *   resolver, which depends on this module).
 * @param {string|null} options.repoRoot
 * @param {(message: string) => void} options.trace
 * @param {boolean} options.filterInherited
 * @param {() => void} options.onWarmupRetry
 * @param {import('../../engine/clock').Clock} [options.clock] Times the waits between
 *   reference retries (src/engine/clock.js).
 * @returns {import('../types').EditorCallerExtras}
 */
function createTypescriptEditorExtras({ ts, services, repoRoot, trace, filterInherited, onWarmupRetry, clock = realClock }) {
  /**
   * Every file this resolver is asked about is the one on disk.
   * @param {string} file Absolute path.
   */
  const headDoc = (file) => ({ file, side: 'head' });
  /** @param {string} f Absolute path. */
  const isTestPath = (f) => isTestFile(repoRoot, f);
  const { makeCqrsEdges } = require('../../engine/edges-cqrs');

  // The call hierarchy reports sibling-subclass dispatch as an incoming call to an
  // override. Filtering needs only syntax, so it costs a parse of the caller file.
  // Owner: these extras, which live as long as their resolver; `clear()` empties it.
  const inherited = filterInherited ? createInheritanceFilter(ts, { trace: /** @type {() => void} */ (trace) }) : null;

  // Same CQRS logic as the CLI, but definition/reference come from the editor's server
  // instead of our own program.
  const cqrsProviders = {
    isTestPath,
    // The CQRS helper's `trace` default is typed `() => void`; ours takes the message.
    trace: /** @type {() => void} */ (trace),
    /**
     * @param {string} file Absolute path.
     * @param {number} offset UTF-16 offset.
     */
    async definitionAt(file, offset) {
      let locations;
      try {
        locations = await services.definitions(headDoc(file), offset);
      } catch (e) { throw new Error(`definition lookup failed: ${/** @type {Error} */ (e).message}`, { cause: e }); }
      const l = locations && locations[0];
      return l && l.start != null ? { file: l.file, offset: l.start } : null;
    },
    /**
     * @param {string} file Absolute path.
     * @param {number} offset UTF-16 offset.
     */
    async referencesTo(file, offset) {
      // An empty reference list before the project is loaded is indistinguishable from
      // "no references", and silently becomes "this handler has no callers". Retry
      // until the server is warm, then trust the answer. A non-empty answer makes the
      // services count the server as warm.
      let locs = [];
      for (let attempt = 0; attempt < (services.isServerWarm(file) ? 1 : 5); attempt++) {
        try {
          locs = (await services.references(headDoc(file), offset)) || [];
        } catch (e) { throw new Error(`reference lookup failed: ${/** @type {Error} */ (e).message}`, { cause: e }); }
        if (locs.length) break;
        if (services.isServerWarm(file)) break;
        onWarmupRetry();
        await clock.sleep(250 * (attempt + 1));
      }
      if (!locs.length) trace(`references: none for ${require('path').basename(file)}@${offset}${services.isServerWarm(file) ? '' : ' (server never warmed)'}`);
      const out = [];
      for (const l of locs) if (l.start != null) out.push({ file: l.file, offset: l.start });
      return out;
    },
  };
  // Owner: one editor analysis generation. The helper's parsed-file cache is
  // replaced by clear(), alongside the resolver's caller answers and the inheritance
  // data. Each query captures its helper (`query`), so an obsolete provider completion
  // can only populate its old cache; that cache is released when the last obsolete query
  // settles. Source mtime/size checks and same-generation reuse remain in makeCqrsEdges.
  let cqrs = ts && makeCqrsEdges(ts, cqrsProviders);

  // Walk-only JSX edges (src/engine/edges-jsx.js): the functions that pass a handler in a
  // JSX attribute (`onClick={f}`), from the server's references and the files on disk.
  const jsxProviders = {
    isTestPath,
    trace,
    /** @param {string} f Absolute path. */
    readText: (f) => readTextOfOffsets(f, { maxBytes: MAX_FILE_BYTES }),
    /**
     * @param {string} file Absolute path. @param {number} pos UTF-16 offset of the name.
     * @returns {Promise<{ refs: Array<{ file: string, start: number }>, failed: boolean, reason?: string }>}
     */
    async referencesTo(file, pos) {
      const refs = await services.references(headDoc(file), pos);
      if (!Array.isArray(refs)) return { refs: [], failed: true, reason: 'its references could not be listed (no answer)' };
      const out = [];
      let unplaced = 0;
      for (const r of refs) {
        if (r.start == null) { unplaced++; continue; }
        if (r.file === file && r.end != null && r.start <= pos && pos < r.end) continue; // the declaration's name
        out.push({ file: r.file, start: r.start });
      }
      return unplaced ? { refs: out, failed: true, reason: `${unplaced} reference(s) could not be placed` } : { refs: out, failed: false };
    },
  };
  // Owner: one editor analysis generation, as `cqrs` above; clear() replaces it with its
  // parsed files and answers. Each query captures the helper it started with.
  let jsx = ts && makeJsxEdges(ts, jsxProviders);

  // The server answers from the projects it has loaded; a component's tests in their own
  // tsconfig are never among them (see engine/unseen-users.js). Before "no callers", look
  // for files that may use the symbol outside them. A search that fails is logged and
  // leaves the server's answer: it is no evidence either way.
  const grep = repoRoot ? gitGrep(makeGit(repoRoot)) : null;

  /**
   * Whether the target is used other than by a call the hierarchy lists: any reference
   * outside its own name that is not an import or export. A call in a test file is not a use:
   * the production query leaves test callers out. One references query.
   * @param {string} file Absolute path. @param {number} pos
   * @returns {Promise<string|null>} VALUE_USE_REASON, a failure reason, or null for no use.
   */
  async function valueUseReason(file, pos) {
    let refs;
    try {
      refs = await services.references(headDoc(file), pos);
    } catch (e) {
      return `its references could not be listed: ${(e && /** @type {Error} */ (e).message) || 'lookup failed'}`;
    }
    if (!Array.isArray(refs)) return 'its references could not be listed (no answer)';
    for (const r of refs) {
      if (r.file === file && r.start != null && r.end != null && r.start <= pos && pos < r.end) continue; // the declaration's name
      const text = r.start != null ? readTextOfOffsets(r.file, { maxBytes: MAX_FILE_BYTES }) : null;
      // A reference that cannot be placed counts, as in `referenceVerdict`.
      const kind = typeof text === 'string' ? referenceKindAt(ts, r.file, text, /** @type {number} */ (r.start)) : 'other';
      if (kind === 'declaration' || (kind === 'call' && isTestPath(r.file))) continue;
      trace(`typescript: value use of ${require('path').basename(file)}@${pos} at ${require('path').basename(r.file)}@${r.start}`);
      return VALUE_USE_REASON;
    }
    return null;
  }

  return {
    // a handler's execute() resolves through ICommandHandler.execute, so the call
    // hierarchy returns every bus.execute() site; none of them reach this handler
    suppressedReason: 'command-bus handler',
    // Callers the inheritance filter drops: sibling-subclass dispatch reported as a call.
    droppedStat: 'inheritedDropped',
    query(file, pos) {
      const queryCqrs = cqrs;
      // Callers the call hierarchy left after the filter (`filter` is skipped when it found none).
      let hierarchyCallers = 0;
      return {
        isSuppressed: () => !!(queryCqrs && queryCqrs.isHandlerExecute(file, pos)),
        filter(callers) {
          const out = inherited && callers.length ? inherited.filterAt(file, pos, callers) : { kept: callers, dropped: 0 };
          hierarchyCallers = out.kept.length;
          return out;
        },
        // No compiler, no command-bus edges: nothing to wait for.
        moreCallers: queryCqrs && (async () => {
          let failure = null;
          let callers = [];
          try {
            const found = await queryCqrs.extraCallers(file, pos);
            callers = found.callers;
            if (found.unresolved.length) failure = `no definition found for ${found.unresolved.join(', ')}`;
          } catch (e) { failure = (e && /** @type {Error} */ (e).message) || 'lookup failed'; }
          // Only with no caller at all: a function used as a value (`onClick={f}`,
          // `addEventListener('x', f)`) has no call hierarchy, and its uses are not "none".
          if (!callers.length && !hierarchyCallers) {
            const value = await valueUseReason(file, pos);
            if (value) return { callers, incompleteReason: value };
          }
          return { callers, incompleteReason: failure && `command-bus callers unavailable — ${failure}` };
        }),
      };
    },
    // Walk-only edges for the impact walk (never callers). Absent without the compiler.
    pathEdges: ts ? ((file, pos) => jsx.pathEdges(file, pos)) : undefined,
    async valueUse(file, pos, skipFile) {
      if (!ts) return null;
      const unlisted = (/** @type {string} */ why) => ({ reason: `its references could not be listed: ${why}`, codes: [CALLER_CODES.QUERY_FAILED] });
      try {
        const refs = await services.references(headDoc(file), pos);
        return Array.isArray(refs) ? findValueUse(ts, refs, { isTestPath, readText: jsxProviders.readText, skipFile }) : unlisted('no answer');
      } catch (e) { return unlisted(e instanceof Error ? e.message : String(e)); }
    },
    async unseenUsers(file, pos) {
      if (!ts || !grep) return null;
      try {
        const found = await findUnseenUsers({ ts, repo: /** @type {string} */ (repoRoot), declFile: file, pos, grep });
        if (!found) return null;
        const reason = unseenUsersReason(found);
        if (reason) trace(`no callers from the server, but ${reason}`);
        return reason;
      } catch (e) {
        trace(`unseen-users search failed for ${require('path').basename(file)}@${pos}: ${e && /** @type {Error} */ (e).message}`);
        return null;
      }
    },
    clear() {
      inherited?.clear();
      cqrs = ts && makeCqrsEdges(ts, cqrsProviders);
      jsx = ts && makeJsxEdges(ts, jsxProviders);
    },
  };
}

module.exports = { createTypescriptEditorExtras };
