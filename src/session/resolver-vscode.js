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
/**
 * Budget: call-hierarchy answers kept for one analysis (`hierarchyAt`). Unit: positions.
 * Default and only value: 5,000, far above the positions one analysis asks about (its
 * changed functions and impact-path nodes, at most a few hundred each). Exhausted: further
 * answers are not kept, so their positions are asked again; nothing is dropped.
 */
const MAX_CACHED_HIERARCHIES = 5000;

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
    // Call-hierarchy answers served from another query at the same position (`hierarchyAt`).
    hierarchyShared: 0,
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
  // Cache: the server's call-hierarchy answer at a position, before any language extras,
  // and queries still running. Both scopes (with and without tests) start from the same
  // answer and differ only in what the extras do with it, so the impact walk's production
  // query and its later question with tests (a top's test callers) share one round trip.
  // Owner and lifetime as for `cache`. Key: file#position. Kept: answers that are ready;
  // one that is not is dropped when it settles, so asking again can still succeed.
  // Bound: MAX_CACHED_HIERARCHIES entries; past it answers are not kept (asked again).
  // Reset: `clear()`, `expectReload()`; `invalidate(file)` drops the file's positions.
  // Caller targets (`askTarget`, `askAt`) are asked through it too. A caller retry run
  // (`beginRetry()`) clears it: an answer given while the server reloaded may be partial.
  /** @type {Map<string, { asked: Promise<any>, warm: boolean, settled: boolean }>} */
  const hierarchies = new Map();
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

  /**
   * The call hierarchy at a position, asked once per analysis while its answer is ready.
   * A query still running is shared only with one asked in the same phase (cold or warm),
   * so a warm query never inherits a cold query's deadline, or the other way round.
   */
  function hierarchyAt(file, pos, options) {
    const key = `${file}#${pos}`;
    const warm = services.isWarm(file);
    const known = hierarchies.get(key);
    if (known && (known.settled || known.warm === warm)) return { asked: known.asked, shared: true };
    const asked = queryHierarchy(services, headDoc(file), pos, options);
    const entry = { asked, warm, settled: false };
    if (hierarchies.size < MAX_CACHED_HIERARCHIES || hierarchies.has(key)) hierarchies.set(key, entry);
    const forget = () => { if (hierarchies.get(key) === entry) hierarchies.delete(key); };
    asked.then((a) => { if (a && a.ready) entry.settled = true; else forget(); }, forget);
    return { asked, shared: false };
  }

  async function warmUp(file, pos, options) {
    const wasWarm = services.isWarm(file);
    const started = clock.now();
    const warm = await services.warmUp(headDoc(file), pos, options);
    if (warm && !wasWarm) stats.warmUpMs = clock.now() - started;
    return warm;
  }

  /**
   * A caller target's call-hierarchy answer, shared for the analysis (`hierarchyAt`).
   * @param {string} file @param {number} pos
   * @param {{ retryRejected: ((reason: string) => boolean)|null, gate: any }} options
   * @returns {Promise<import('../languages/callers-from-hierarchy').HierarchyQuery>}
   */
  function askTarget(file, pos, options) {
    const { asked, shared } = hierarchyAt(file, pos, options);
    // Server queries only: an answer from another query is `targetAnswersShared`.
    if (shared) stats.targetAnswersShared++;
    else stats.callerTargetQueries++;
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
    // A query the language's extras know the server answers wrongly (a TypeScript
    // command-bus handler) is not asked; its empty answer settles as unknown.
    const isHandler = !!(extras && extras.isSuppressed());
    if (isHandler) stats.cqrsSuppressed++;
    const retryRejected = languageExtras?.retryRejected ?? null;
    const gate = languageExtras?.queryGate ?? null;
    const got = isHandler ? { asked: Promise.resolve({ ready: true, rows: [] }), shared: false } : hierarchyAt(file, pos, { retryRejected, gate });
    if (got.shared) stats.hierarchyShared++;
    const answer = await got.asked;
    const { shared } = got;
    if (startedGeneration !== generation) return staleAnswer();
    const { ready } = answer;
    // The query stats count server round trips: an answer shared from another query at
    // this position (`hierarchyShared`) is neither a query, a duration nor another empty one.
    if (!shared) {
      stats.incomingCalls++;
      const dt = clock.now() - t;
      stats.incomingMs += dt;
      stats.durations.push(dt);
      if (!stats.slowest || dt > stats.slowest.ms) stats.slowest = { ms: dt, file, pos };
      if (dt > 3000) trace(`slow query ${dt}ms  ${file}@${pos}`);
      if (answer.ready && !answer.rows.length) { stats.resolvedEmpty++; stats.emptyAt.push({ file, pos }); }
    }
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

  /** `EditorCallerExtras.valueUse`, for a language that has it. */
  async function valueUse(file, pos, skipFile) {
    const extras = extrasFor(file);
    return extras && extras.valueUse ? extras.valueUse(file, pos, skipFile) : null;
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
    valueUse,
    warmUp,
    isWarm: () => services.isWarm(),
    /**
     * The server is about to reload its projects (the worktree moved under it, as a
     * checkout does): treat it as cold until a caller query answers again. The server's
     * own answers (call hierarchies, references) are dropped; the caller answers built from
     * them (`cache`, `queryStates`) stay until `clear()`, which the session calls when the
     * analysis after the reload starts. Clearing them here would not end the analysis, so
     * a query still running could store its pre-reload answer again.
     */
    expectReload() {
      // Answers from before the reload describe the projects the server is about to drop.
      hierarchies.clear();
      services.expectReload();
    },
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
      for (const k of [...hierarchies.keys()]) if (k.startsWith(`${file}#`)) hierarchies.delete(k);
      // A reference list at any position may name the file, so all of them are dropped.
      services.forgetReferences();
      for (const k of [...queryStates.keys()]) if (k.slice(1).startsWith(`${file}#`)) queryStates.delete(k);
    },
    /**
     * A caller retry run starts (src/session/session.js): the answers stay, but caller
     * targets are asked again with the queries that did not finish.
     */
    beginRetry() {
      hierarchies.clear();
      // The same holds for reference lists: one given while a project loaded may be partial.
      services.forgetReferences();
      // A language's run-wide evidence (C#: a recorded miss, review FP5) is the retry's own.
      for (const extras of extrasByLanguage.values()) if (extras.beginRetry) extras.beginRetry();
    },
    clear() {
      generation++;
      services.beginAnalysis();
      cache.clear();
      queryStates.clear();
      hierarchies.clear();
      for (const extras of extrasByLanguage.values()) extras.clear();
      for (const key of Object.keys(stats)) delete stats[key];
      Object.assign(stats, initialStats());
    },
  };
}
module.exports = { createVscodeResolver };
