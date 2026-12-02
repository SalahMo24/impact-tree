'use strict';
const vscode = require('vscode');
const path = require('path');
const { languageFor } = require('../languages/index');
const { createVscodeServices } = require('./services-vscode');
const { realClock } = require('../engine/clock');
const { callersFromHierarchy, queryHierarchy, applyCallerExtras } = require('../languages/callers-from-hierarchy');

// Callers from the editor's already-running language server, for any language. Talking to
// the server (the request cap, deadlines, the cold phase, retries, warm-up, offset
// conversion from disk, never opening documents) is `createVscodeServices`
// (src/session/services-vscode.js); reading call hierarchies and references into caller answers is
// `callersFromHierarchy` (src/languages/callers-from-hierarchy.js). This resolver adds the
// cache, the analysis generation and the stats, and applies a language's own extras
// (`LanguageProvider.editorCallers`, such as TypeScript's inheritance filter, command-bus
// edges and unseen users) to the targets of that language only.
//
// `scratchDir` (absolute, or null) is where the services write temporary base-side copies
// to ask a server about (see createVscodeServices). The services are exposed as
// `resolver.services`: the analysis reads server-backed languages' symbols (Go) through
// them (`analyze()`'s `languageServices`), sharing this resolver's request cap and
// deadlines.
//
// `clock` (src/engine/clock.js) times the services' deadlines, budgets and retries, the
// language extras' retry waits, and the durations in the stats.
function createVscodeResolver({
  retries = 4, retryDelayMs = 250, queryTimeoutMs = 5000, coldQueryTimeoutMs = 60000, coldBudgetMs = 120000,
  ts = null, trace = () => {}, filterInherited = true, repoRoot = null, scratchDir = null, clock = realClock,
} = {}) {
  // incomingMs sums concurrent durations, so it exceeds wall time once queries overlap.
  // Keep it for cost, but record the distribution and let the caller time the phase.
  const initialStats = () => ({
    incomingCalls: 0, incomingMs: 0, cacheHits: 0, warmupRetries: 0,
    skipped: 0, resolvedEmpty: 0, cqrsEdges: 0, cqrsSuppressed: 0, durations: [], emptyAt: [],
    inheritedDropped: 0, unseenUsers: 0, valueUsesDropped: 0, callerTargetQueries: 0, pathEdgeQueries: 0,
    // Caller-target asks served by the target memo (`askTarget`) instead of the server.
    targetAnswersShared: 0,
  });
  const stats = initialStats();
  // Validates the deadlines and budgets (see createVscodeServices for each one's range and
  // what happens when it runs out). Owner: this resolver; the server state it tracks lives
  // as long as the resolver, and clear() starts a new analysis in it.
  const services = createVscodeServices({
    vscode, scratchDir, repoRoot, retries, retryDelayMs, queryTimeoutMs, coldQueryTimeoutMs, coldBudgetMs, trace, clock,
    onRetry: () => { stats.warmupRetries++; },
  });
  /** Every file this resolver is asked about is the one on disk. */
  const headDoc = (file) => ({ file, side: 'head' });
  // Cache: caller answers that hold for the analysis (`cache`) and how each query ended
  // (`queryStates`). Owner: this resolver, which the session keeps for the window
  // (`session.resolver`, created in src/session/readiness.js). Key: target file#position and
  // whether tests were searched. The repository, TypeScript module and the inherited-member
  // setting are fixed when the resolver is created, and files are assumed not to change
  // during an analysis. Invalidation: the session calls `clear()` at the start of every
  // local analysis (not before a caller retry run); `invalidate(file)` drops the entries
  // naming a file. A cached answer is complete, or answered but incomplete with a lasting
  // reason (`applyCallerExtras`' `lasting`: the language's `moreCallers` said so, S8); any
  // other incomplete answer is never cached, so a retry run asks it again. Disposal:
  // `session.dispose()` drops the resolver and with it these maps.
  /** @type {Map<string, import('../engine/caller-contract').CallerAnswer>} */
  const cache = new Map();
  const queryStates = new Map();
  // Memo: the call-hierarchy answers at caller targets (`askAt`), by file#pos, shared while
  // in flight (many implementations of one interface member ask the same position). Only
  // answered queries are kept; a failed one is dropped once settled, so it is asked again.
  // Owner: this resolver. Invalidation: `clear()`, `beginRetry()` (a caller retry run asks
  // its targets again: an answer given while the server reloaded may be partial) and
  // `invalidate(file)`. Disposal: with the resolver.
  /** @type {Map<string, Promise<import('../languages/callers-from-hierarchy').HierarchyQuery>>} */
  const targetAnswers = new Map();
  // Clearing starts a new analysis. The editor cannot cancel an older query, so its
  // late answer must not repopulate these maps after the replacement has cleared them.
  let generation = 0;
  const staleAnswer = () => ({ callers: [], complete: false, reason: 'caller query belongs to an earlier analysis' });

  // A language's own caller extras, made the first time a target of that language is
  // asked about. Owner: this resolver; each keeps what it learns until `clear()`.
  // Key: the language id. `ts` is passed to every language's extras; only TypeScript's
  // read it. Disposal: with the resolver.
  /** @type {Map<string, import('../languages/types').EditorCallerExtras>} */
  const extrasByLanguage = new Map();
  const extrasOptions = {
    ts, services, repoRoot, trace, filterInherited, clock, onWarmupRetry: () => { stats.warmupRetries++; },
  };
  const languageOf = (file) => languageFor(repoRoot ? path.relative(repoRoot, file).split(path.sep).join('/') : file);
  /** @returns {import('../languages/types').EditorCallerExtras|null} */
  function extrasFor(file) {
    const language = languageOf(file);
    if (!language || !language.editorCallers) return null;
    let extras = extrasByLanguage.get(language.id);
    if (!extras) {
      extras = language.editorCallers(extrasOptions);
      extrasByLanguage.set(language.id, extras);
    }
    return extras;
  }

  async function warmUp(file, pos, options) {
    const wasWarm = services.isWarm();
    const started = clock.now();
    const warm = await services.warmUp(headDoc(file), pos, options);
    if (warm && !wasWarm) stats.warmUpMs = clock.now() - started;
    return warm;
  }

  /**
   * A caller target's call-hierarchy answer, memoised for the analysis (`targetAnswers`).
   * @param {string} file @param {number} pos
   * @param {{ retryRejected: ((reason: string) => boolean)|null, gate: any }} options
   * @returns {Promise<import('../languages/callers-from-hierarchy').HierarchyQuery>}
   */
  function askTarget(file, pos, options) {
    const id = `${file}#${pos}`;
    const had = targetAnswers.get(id);
    if (had) { stats.targetAnswersShared++; return had; }
    // Server queries only: a memo hit is `targetAnswersShared`.
    stats.callerTargetQueries++;
    const asked = queryHierarchy(services, headDoc(file), pos, options);
    targetAnswers.set(id, asked);
    // A failed answer is not kept (this entry only: `clear()` may have replaced it).
    const drop = () => { if (targetAnswers.get(id) === asked) targetAnswers.delete(id); };
    asked.then((a) => { if (!a.ready) drop(); }, drop);
    return asked;
  }

  // `complete: false` means the query did not finish or cannot list every caller, so
  // `callers` may be missing some or all of them. Complete answers are cached, and
  // incomplete ones only when their reason is lasting (S8), so asking again can still
  // succeed for any other.
  /** @returns {Promise<import('../engine/caller-contract').CallerAnswer>} */
  async function incomingWithStatus(file, pos, withTests = true) {
    const startedGeneration = generation;
    // Taken now, so a query that outlives `clear()` keeps its generation's extras.
    const languageExtras = extrasFor(file);
    const extras = languageExtras?.query(file, pos) ?? null;
    const key = `${withTests ? 'A' : 'P'}${file}#${pos}`;
    const cached = cache.get(key);
    if (cached) { stats.cacheHits++; return { ...cached, callers: cached.callers.slice() }; }
    // A production-only answer is the all-callers answer without its test callers, so a
    // query the resolve phase already made (the impact walk asks every changed function
    // again, without tests) is served from it: a cached one (complete, or incomplete for a
    // lasting reason, which it keeps) by filtering, an unfinished one by repeating how it
    // ended. Asking the server again would cost the same round trip, and for a query that
    // timed out, the same timeout a second time. An incomplete A keeps its reasons, also one
    // only a test caller caused (a value use, an outside-repo caller): P may read more
    // incomplete than asked alone would; never less.
    if (!withTests) {
      const all = cache.get(`A${file}#${pos}`);
      if (all) { stats.cacheHits++; return { ...all, callers: all.callers.filter((c) => !c.test) }; }
      const allKey = `A${file}#${pos}`;
      const ended = queryStates.get(allKey);
      if (ended && !ended.ready) {
        stats.cacheHits++;
        return { callers: [], complete: false, reason: ended.reason, ...(ended.retryable ? { retryable: true } : {}) };
      }
    }
    const t = clock.now();
    stats.incomingCalls++;
    // A query the language's extras know the server answers wrongly (a TypeScript
    // command-bus handler) is not asked; its empty answer settles as unknown.
    const isHandler = !!(extras && extras.isSuppressed());
    if (isHandler) stats.cqrsSuppressed++;
    const retryRejected = languageExtras?.retryRejected ?? null;
    const gate = languageExtras?.queryGate ?? null;
    const answer = isHandler ? { ready: true, rows: [] } : await queryHierarchy(services, headDoc(file), pos, { retryRejected, gate });
    if (startedGeneration !== generation) return staleAnswer();
    const { ready } = answer;
    const dt = clock.now() - t;
    stats.incomingMs += dt;
    stats.durations.push(dt);
    if (!stats.slowest || dt > stats.slowest.ms) stats.slowest = { ms: dt, file, pos };
    if (dt > 3000) trace(`slow query ${dt}ms  ${file}@${pos}`);
    if (answer.ready && !answer.rows.length) { stats.resolvedEmpty++; stats.emptyAt.push({ file, pos }); }
    // The language's extras, in the order the harness applies them too (applyCallerExtras):
    // the language's other caller positions (Python: an `__init__`'s class) are asked and
    // merged; an explained failure (Go: a file outside the active build) is not retryable;
    // `filter` drops what the server over-reports; `moreCallers` adds what it cannot see.
    const applied = await applyCallerExtras(answer, {
      extras: languageExtras, query: extras, file, pos, withTests,
      askAt: (f, p) => askTarget(f, p, { retryRejected, gate }),
      isStale: () => startedGeneration !== generation,
    });
    if (applied.stale) return staleAnswer();
    const result = applied.answer;
    // `applied.ready`: every query answered (the main one, and each caller target's).
    if (!applied.ready) {
      const reason = applied.explainedReason || (ready ? result.reason : answer.reason) || result.reason;
      queryStates.set(key, { ready: false, reason, isHandler, retryable: !!result.retryable });
      stats.skipped++;
      if (reason) stats.lastReason = reason;
      return result;
    }
    queryStates.set(key, { ready: true, reason: undefined, isHandler, retryable: false });
    // What a language's filter drops: TypeScript's inherited-member over-reports, Go's and
    // Python's callers that only use the function as a value.
    if (extras) stats[languageExtras ? languageExtras.droppedStat : 'inheritedDropped'] += applied.dropped;
    stats.cqrsEdges += applied.added;
    // Kept: a complete answer, or an incomplete one whose reason lasts the analysis (S8).
    if (result.complete || applied.lasting) cache.set(key, { ...result, callers: result.callers.slice() });
    return result;
  }

  /** @returns {Promise<string|null>} The reason the answer is unknown, or null. */
  async function unseenUsers(file, pos) {
    const extras = extrasFor(file);
    const reason = extras ? await extras.unseenUsers(file, pos) : null;
    if (reason) stats.unseenUsers++;
    return reason;
  }

  /**
   * Walk-only edges (`EditorCallerExtras.pathEdges`): asked by the impact walk alone, never
   * merged into the callers or cached here (the language's extras own their answers).
   * @returns {Promise<import('../engine/caller-contract').PathEdgesAnswer>}
   */
  async function pathEdges(file, pos) {
    const extras = extrasFor(file);
    if (!extras || !extras.pathEdges) return { rows: [], complete: true };
    stats.pathEdgeQueries++;
    return extras.pathEdges(file, pos);
  }

  async function incoming(file, pos, withTests = true) {
    return (await incomingWithStatus(file, pos, withTests)).callers;
  }

  return {
    kind: 'vscode-callhierarchy',
    services,
    incoming,
    incomingWithStatus,
    pathEdges,
    warmUp,
    isWarm: () => services.isWarm(),
    /**
     * The server is about to reload its projects (the worktree moved under it, as a
     * checkout does): treat it as cold until a caller query answers again.
     */
    expectReload: () => services.expectReload(),
    /** @returns {Promise<import('../engine/caller-contract').CallerState>} */
    async callerState(file, pos, { isConstructor = false } = {}) {
      return callersFromHierarchy(services, {
        doc: headDoc(file), pos, isConstructor,
        incoming: () => incomingWithStatus(file, pos),
        // A completed empty answer whose query did not finish (or was suppressed as a
        // command-bus handler) says nothing about callers.
        settle: () => {
          const status = queryStates.get(`A${file}#${pos}`);
          if (!status?.ready) {
            return { state: 'unknown', reason: status?.reason || 'caller query did not complete', callers: [], complete: false, ...(status?.retryable ? { retryable: true } : {}) };
          }
          if (status.isHandler && !isConstructor) return { state: 'unknown', reason: extrasFor(file)?.suppressedReason || 'caller query not asked', callers: [], complete: false };
          return null;
        },
        unseenUsers: () => unseenUsers(file, pos),
      });
    },
    stats: () => {
      const d = stats.durations.slice().sort((a, b) => a - b);
      return {
        ...stats,
        minMs: d[0] || 0,
        medianMs: d.length ? d[Math.floor(d.length / 2)] : 0,
        maxMs: d[d.length - 1] || 0,
      };
    },
    invalidate(file) {
      for (const k of [...cache.keys()]) if (k.includes(file)) cache.delete(k);
      for (const k of [...queryStates.keys()]) if (k.slice(1).startsWith(`${file}#`)) queryStates.delete(k);
      for (const k of [...targetAnswers.keys()]) if (k.startsWith(`${file}#`)) targetAnswers.delete(k);
    },
    /**
     * A caller retry run starts (src/session/session.js): the answers stay, but caller
     * targets are asked again with the queries that did not finish.
     */
    beginRetry() {
      targetAnswers.clear();
      // A language's run-wide evidence (C#: a recorded miss, review FP5) is the retry's own.
      for (const extras of extrasByLanguage.values()) if (extras.beginRetry) extras.beginRetry();
    },
    clear() {
      generation++;
      services.beginAnalysis();
      cache.clear();
      queryStates.clear();
      targetAnswers.clear();
      for (const extras of extrasByLanguage.values()) extras.clear();
      for (const key of Object.keys(stats)) delete stats[key];
      Object.assign(stats, initialStats());
    },
  };
}
module.exports = { createVscodeResolver };
