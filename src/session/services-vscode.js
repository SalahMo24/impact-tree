// @ts-check
'use strict';
const fs = require('fs');
const path = require('path');
const { isTestFile } = require('../engine/diff');
const { offsetToPosition, positionToOffset } = require('../engine/textpos');
const { withDeadline } = require('../engine/deadline');
const { realClock } = require('../engine/clock');

// The editor's language servers, as `LanguageServices` (src/languages/types.js): the
// editor's provider commands (`vscode.prepareCallHierarchy`, …), so any language whose
// extension provides them is answered by the server already running, incrementally and
// with no second program. Everything about talking to a server that is the same for every
// language lives here: the outstanding-request cap, the prepared-hierarchy budget (VS Code
// keeps only 10 prepared models), per-command deadlines, the cold phase while the server
// loads its projects, retries until it is up, and warm-up. What to ask and how to read the
// answer for a language is the provider's.
//
// Deliberately never calls vscode.workspace.openTextDocument. Doing so forces the
// editor to sync the document to the extension host, which Cursor rejects for many
// files ("Documents above the size limit cannot be synchronized with extensions") and
// which costs a round trip per caller. Offsets are converted from disk instead
// (src/engine/textpos.js), which is exact: editor positions count UTF-16 code units per
// line, as JS strings do.

/**
 * The part of the `vscode` module these services use. It is passed in, not required, so
 * the services run without the editor and a test's stub is never cached in this module.
 * @typedef {object} VscodeApi
 * @property {{ executeCommand: (command: string, ...args: any[]) => PromiseLike<unknown> }} commands
 * @property {{ file: (path: string) => unknown }} Uri
 * @property {new (line: number, character: number) => unknown} Position
 * @property {{ getLanguages: () => PromiseLike<string[]> }} [languages]
 */

/**
 * The editor's services: `LanguageServices` plus the editor-only lifecycle the resolver
 * drives.
 * @typedef {import('../languages/types').LanguageServices & {
 *   callerQuery: <T>(run: (scope: import('../languages/types').LanguageServices) => Promise<T>) => Promise<T>,
 *   warmUp: (doc: import('../languages/types').DocRef, pos: number, options?: { timeoutMs?: number }) => Promise<boolean>,
 *   isWarm: () => boolean,
 *   isServerWarm: () => boolean,
 *   expectReload: () => void,
 *   beginAnalysis: () => void,
 *   forgetReferences: () => void,
 *   workspaceSymbols: (query: string, timeoutMs?: number) => Promise<Array<{ name: string, file: string }>|null>,
 * }} VscodeServices
 * - `isWarm()`: a caller query (incoming calls) answered, so the server has the project
 *   loaded and caller queries get the ordinary deadline.
 * - `isServerWarm()`: the server answered a call-hierarchy item or a non-empty reference
 *   list, which needs only one parsed file. Until then empty answers are retried, since a
 *   server that is not up answers nothing.
 * - `expectReload()`: the server is about to reload its projects (a checkout moved the
 *   worktree under it), or a load just ended (C#): treat it as cold again. A warm-up or
 *   caller query sent before the call and answered after it does not make it warm again.
 * - `forgetReferences()`: drops every kept reference answer (a file changed).
 * - `beginAnalysis()`: a new analysis starts. Cold queries still queued from the previous
 *   one ask nothing and reject, and the new analysis gets the whole cold budget.
 */

/** A request ran past its deadline or hit the outstanding-request cap. */
const RETRYABLE = /timed out|outstanding requests/;

/**
 * At most this many provider requests outstanding at once (the maximum analysis
 * concurrency), across analyses, until the underlying promises settle: a timed-out command
 * still holds a real provider request. A request past the cap rejects at once, retryable,
 * rather than queue without bound behind a stalled server.
 */
const MAX_OUTSTANDING_REQUESTS = 32;

/**
 * Budget: call hierarchies prepared and not yet asked for their incoming calls. Unit:
 * `vscode.prepareCallHierarchy` requests. Owner: these services; enforced in
 * `prepareItems` before a prepare is sent. Why: VS Code keeps the models behind prepared
 * items in one cache of 10 (`_executePrepareCallHierarchy` disposes the oldest while it
 * holds more than 10, whoever prepared them) and answers `vscode.provideIncomingCalls` of
 * an evicted item with `[]`, which would read as "no callers". A slot is taken before the
 * prepare is sent and held until the incoming-calls request of one of its items is sent
 * (requests reach the editor in the order they are sent, so that item's model is looked up
 * before any later prepare lands), or, when the caller gets no item (none listed, a
 * rejection, our deadline passed first), until the server answers the prepare: a late
 * answer still adds a model. So at most 8 of our models are waiting when one is asked,
 * leaving 2 for other extensions. 8 is also the default caller concurrency
 * (`impactTree.concurrency`), so by default nothing waits. Exhaustion: the prepare waits,
 * first come first served, within its own deadline; past it, it rejects "timed out",
 * retryable. A caller given items must ask the incoming calls of one of them (the shared
 * `queryHierarchy` does), or the slot stays taken.
 */
const MAX_PREPARED_HIERARCHIES = 8;

/**
 * Budget: the longest base-side text written to a temporary file to be asked about
 * (`documentSymbols` with `side: 'base'`). Unit: UTF-16 code units (`text.length`).
 * Default and only value: 2 Mi (2,097,152), the size the PR preview fetches per file
 * (src/github/github-request.js); a source file larger than that is generated or vendored code.
 * Enforced before anything is written. Exhausted: the request rejects with the size in
 * its reason (not retryable), so the file is reported as not analysed, never as having
 * no symbols.
 */
const MAX_BASE_TEXT_CHARS = 2 * 1024 * 1024;

/**
 * Budget: reference answers kept for one analysis (see `references`). Unit: positions.
 * Default and only value: 5,000, far above the positions one analysis asks about (each
 * changed function and impact-path node with no caller). Exhausted: further answers are
 * not kept, so their positions are asked again; nothing is dropped.
 */
const MAX_CACHED_REFERENCES = 5000;

/**
 * Temporary base-side copies older than this are leftovers of a window that stopped
 * before its `finally` ran, and are removed when services are created. Unit: ms. Ten
 * minutes is far above any request deadline here (at most 120 s), so a copy another
 * window is still asking about (the OS temp folder is shared) is never removed.
 */
const STALE_BASE_COPY_MS = 10 * 60 * 1000;

/**
 * Budget: directory entries the leftover sweep looks at in one run. Unit: entries.
 * Default and only value: 1000. Each request removes its own copy, so leftovers come only
 * from crashes; past the cap the rest wait for the next window's sweep.
 */
const MAX_SWEEP_ENTRIES = 1000;

/** Prefix of the per-request subdirectory a base-side copy is written in. */
const BASE_COPY_PREFIX = 'base-';

/** A failed request, with the reason shown to the reviewer as its message. */
class ServiceError extends Error {
  /**
   * @param {string} message
   * @param {{ retryable?: boolean, cause?: unknown }} [options] `retryable`: the server did
   *   not answer in time or was not ready; the same request may succeed later.
   */
  constructor(message, { retryable = false, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ServiceError';
    this.retryable = retryable;
  }
}

/**
 * A provider's or the deadline's rejection as a ServiceError. Its message is kept as is,
 * since it becomes the reason; a timeout, whether ours or the provider's own, and the
 * outstanding-request cap are retryable.
 * @param {unknown} error
 */
function asServiceError(error) {
  if (error instanceof ServiceError) return error;
  const message = error instanceof Error ? error.message : String((error && /** @type {any} */ (error).message) || '');
  return new ServiceError(message, { retryable: RETRYABLE.test(message), cause: error });
}

/** @param {unknown} value @returns {value is Record<string, any>} */
const isObject = (value) => typeof value === 'object' && value !== null;

/** @param {unknown} p @returns {p is { line: number, character: number }} */
const isPosition = (p) => isObject(p) && Number.isInteger(p.line) && Number.isInteger(p.character);

/** @param {unknown} r @returns {r is { start: { line: number, character: number }, end: { line: number, character: number } }} */
const isRange = (r) => isObject(r) && isPosition(r.start) && isPosition(r.end);

/** @param {unknown} uri @returns {string|null} The file path of a `file:` URI object. */
const fsPathOf = (uri) => (isObject(uri) && typeof uri.fsPath === 'string' ? uri.fsPath : null);

/**
 * Offset conversion against a given text rather than a file on disk, with the clamping
 * src/engine/textpos.js applies: a line past the end is the last line, a character past
 * the end of the text is its end.
 * @param {string} text
 * @returns {(line: number, character: number) => number}
 */
function offsetsInText(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (line, character) => {
    const l = Math.max(0, Math.min(line, starts.length - 1));
    return Math.min(starts[l] + Math.max(0, character), text.length);
  };
}

/**
 * Removes the base-side copies a stopped window left in `scratchDir`: subdirectories named
 * `base-…` last modified more than `maxAgeMs` ago. Looks at most MAX_SWEEP_ENTRIES
 * entries. A missing folder is nothing to sweep; any other failure rejects.
 * @param {string} scratchDir Absolute.
 * @param {{ nowMs?: number, maxAgeMs?: number, clock?: import('../engine/clock').Clock }} [options]
 *   `nowMs` defaults to `clock.now()` (src/engine/clock.js).
 * @returns {Promise<number>} How many it removed.
 */
async function sweepBaseCopies(scratchDir, { clock = realClock, nowMs = clock.now(), maxAgeMs = STALE_BASE_COPY_MS } = {}) {
  /** @type {fs.Dirent[]} */
  let entries;
  try { entries = await fs.promises.readdir(scratchDir, { withFileTypes: true }); }
  catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return 0;
    throw e;
  }
  let removed = 0;
  for (const entry of entries.slice(0, MAX_SWEEP_ENTRIES)) {
    if (!entry.isDirectory() || !entry.name.startsWith(BASE_COPY_PREFIX)) continue;
    const dir = path.join(scratchDir, entry.name);
    const { mtimeMs } = await fs.promises.stat(dir);
    if (nowMs - mtimeMs <= maxAgeMs) continue;
    await fs.promises.rm(dir, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

/**
 * Creates the services. Budgets (all validated here; a value outside its range throws a
 * RangeError):
 * - `queryTimeoutMs` (default 5000, 1..120000): the wait for one provider command once
 *   the server answers caller queries. Five seconds admits ordinary warm queries (median
 *   384 ms in the live review) but stops a 27–92 s server stall from gating caller results.
 *   The provider keeps running; only this bounded wait ends. Exhausted: the request
 *   rejects, retryable.
 * - `coldQueryTimeoutMs` (default 60000, 1..120000): while the server is still loading its
 *   projects (after the window opens or a checkout), every query waits behind that load;
 *   eight parallel queries at five seconds each all time out. Until one caller query has
 *   answered (`isWarm()`), caller queries run one at a time (`callerQuery`), each allowed
 *   this long for the whole query. It is also the deadline of a document-symbol request
 *   until one has answered (the first may wait for the server to start); later ones get
 *   `queryTimeoutMs`.
 * - `coldBudgetMs` (default 120000, 0..600000): the total time cold caller queries may take
 *   in one analysis (`beginAnalysis()` resets it). Past it caller queries run in parallel
 *   at `queryTimeoutMs` again, and what times out is retryable (the session retries it
 *   once the server is up).
 * - `retries` (default 4, 0..20) and `retryDelayMs` (default 250, 0..10000): before the
 *   server is up, an empty call-hierarchy answer outside the cold phase is asked again up
 *   to `retries` times, waiting `retryDelayMs × attempt` between. Exhausted: rejects
 *   "language server not ready", retryable.
 *
 * Base-side documents (gate L1, decided (b)): the language servers serve only `file:`
 * documents (G0: gopls refuses any other scheme, and the Go extension forwards only
 * `file:` ones), so `documentSymbols` of a base side writes its `text` to a temporary file
 * with the same base name, asks for that file's symbols, converts their positions against
 * `text`, and removes the file in `finally`, whether the request answered, failed or timed
 * out. Owner: the request; each gets its own new subdirectory of `scratchDir`
 * (`base-XXXXXX`), so concurrent requests, of this window or another sharing the folder,
 * never touch each other's copy. Text over MAX_BASE_TEXT_CHARS is refused before writing.
 * A window that stops mid-request leaves its copy behind; creating the services sweeps
 * copies older than STALE_BASE_COPY_MS (`sweepBaseCopies`), in the background, logging a
 * failure through `trace`. Without `scratchDir` base sides have no answer (`null`). Every
 * other base-side question (call hierarchy, references, …) has no answer either: callers
 * are always asked on the head.
 * @param {object} options
 * @param {VscodeApi} options.vscode
 * @param {string|null} [options.scratchDir] Absolute folder for the temporary base-side
 *   copies, created when first needed: the extension's storage (src/extension.js). Null:
 *   base-side symbols are not served.
 * @param {string|null} [options.repoRoot] Decides which callers are tests.
 * @param {number} [options.retries]
 * @param {number} [options.retryDelayMs]
 * @param {number} [options.queryTimeoutMs]
 * @param {number} [options.coldQueryTimeoutMs]
 * @param {number} [options.coldBudgetMs]
 * @param {(message: string) => void} [options.trace]
 * @param {() => void} [options.onRetry] Called for each empty answer asked again while the
 *   server is not up (the resolver's `warmupRetries`).
 * @param {import('../engine/clock').Clock} [options.clock] Times every deadline, budget,
 *   retry wait and poll here, and the sweep's age (src/engine/clock.js).
 * @returns {VscodeServices}
 */
function createVscodeServices({
  vscode, scratchDir = null, repoRoot = null, retries = 4, retryDelayMs = 250, queryTimeoutMs = 5000,
  coldQueryTimeoutMs = 60000, coldBudgetMs = 120000, trace = () => {}, onRetry = () => {}, clock = realClock,
}) {
  if (scratchDir !== null && (typeof scratchDir !== 'string' || !path.isAbsolute(scratchDir))) throw new TypeError('scratchDir must be an absolute path or null');
  if (!Number.isSafeInteger(queryTimeoutMs) || queryTimeoutMs < 1 || queryTimeoutMs > 120000) throw new RangeError('query timeout must be 1..120000 ms');
  if (!Number.isSafeInteger(coldQueryTimeoutMs) || coldQueryTimeoutMs < 1 || coldQueryTimeoutMs > 120000) throw new RangeError('cold query timeout must be 1..120000 ms');
  if (!Number.isSafeInteger(coldBudgetMs) || coldBudgetMs < 0 || coldBudgetMs > 600000) throw new RangeError('cold budget must be 0..600000 ms');
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > 20) throw new RangeError('retries must be 0..20');
  if (!Number.isSafeInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 10000) throw new RangeError('retry delay must be 0..10000 ms');

  // State of the server as these services have seen it. Owner: these services, which the
  // resolver keeps for the window (src/session/readiness.js). Reset: `expectReload()`.
  // `serverWarm`: see isServerWarm(). `callersReady`: see isWarm(). `symbolsAnsweredFor`:
  // the file extensions (`.go`, …) whose server has answered a document-symbol request
  // with a list, so it is running; see `askSymbols`. Each language has its own server, so
  // one answering says nothing about another. Not reset by `expectReload()`: symbols need
  // no project load.
  let serverWarm = false;
  let callersReady = false;
  // Bumped by `expectReload()` (review S2): a request sent before a reload began must not set
  // `serverWarm`/`callersReady` when it answers after it, or a warm-up answered by a server
  // still loading would mark the loaded server warm again. Each setter compares the value it
  // captured before sending.
  let loadGeneration = 0;
  /** @type {Set<string>} */
  const symbolsAnsweredFor = new Set();
  // Cache: reference answers, and queries still running, so one analysis asks the server
  // once per position (TypeScript's value-use check, the empty-answer verdict and the JSX
  // edges each ask about the same function). Owner: these services. Key: side, file and
  // UTF-16 offset; files are assumed not to change during an analysis. Kept: a list from a
  // server that is up (non-empty, or empty when asked of a warm one); a failure or an untrusted
  // empty list is dropped when it settles. Bound: MAX_CACHED_REFERENCES entries; past it
  // queries are asked without being kept. Reset: beginAnalysis() and expectReload().
  // Callers get a copy of the list.
  // A caller retry run drops them too (`forgetReferences()`, called by the resolver's
  // `beginRetry()`): a list given while a project loaded may be partial.
  /** @type {Map<string, { asked: Promise<import('../languages/types').ServerLocation[]|null>, warm: boolean, settled: boolean }>} */
  const referencesAsked = new Map();
  if (scratchDir) {
    sweepBaseCopies(scratchDir, { clock }).then(
      (removed) => { if (removed) trace(`removed ${removed} leftover base-side cop${removed === 1 ? 'y' : 'ies'} from ${scratchDir}`); },
      (e) => trace(`sweeping leftover base-side copies in ${scratchDir} failed: ${e && e.message}`));
  }
  // The cold phase (see coldQueryTimeoutMs). Owner: these services. `coldTurn` is the end
  // of the queue of cold caller queries; each waits for the one before it. `coldSpentMs` is
  // the time cold queries took in this analysis. `analysis` counts beginAnalysis() calls:
  // a query that waited in the queue across one asks nothing, since the analysis that
  // wanted its answer is gone. Reset: beginAnalysis() and expectReload() reset coldSpentMs.
  /** @type {Promise<void>} */
  let coldTurn = Promise.resolve();
  let coldSpentMs = 0;
  let analysis = 0;
  const coldPhase = () => !callersReady && coldSpentMs < coldBudgetMs;
  // Requests sent and not yet settled (see MAX_OUTSTANDING_REQUESTS).
  let providerRequests = 0;
  // Never negative: time may pass between checking what is left and waiting for it.
  const sleep = (/** @type {number} */ ms) => clock.sleep(Math.max(0, ms));

  /**
   * @param {string} name @param {unknown[]} args
   * @param {() => void} [onSent] Called once the command is sent (synchronously after it).
   */
  async function requestProvider(name, args, onSent) {
    if (providerRequests >= MAX_OUTSTANDING_REQUESTS) {
      throw new ServiceError(`language server has ${MAX_OUTSTANDING_REQUESTS} outstanding requests — retry when it responds`, { retryable: true });
    }
    providerRequests++;
    try {
      const answer = vscode.commands.executeCommand(name, ...args);
      if (onSent) onSent();
      return await answer;
    } finally { providerRequests--; }
  }

  // Prepared call hierarchies (see MAX_PREPARED_HIERARCHIES). Owner: these services.
  // `preparedSlots`: slots taken; `slotWaiters`: prepares waiting for one, first come
  // first served; `slotOfItem`: the release of the slot an item's prepare holds, until
  // its incoming calls are sent. A release is idempotent.
  let preparedSlots = 0;
  /** @type {Array<() => void>} */
  const slotWaiters = [];
  /** @type {WeakMap<object, () => void>} */
  const slotOfItem = new WeakMap();
  /** @returns {Promise<() => void>} */
  function takeSlot() {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const next = slotWaiters.shift();
      if (next) next(); // the slot passes on, so `preparedSlots` stays
      else preparedSlots--;
    };
    if (preparedSlots < MAX_PREPARED_HIERARCHIES) { preparedSlots++; return Promise.resolve(release); }
    return new Promise((resolve) => { slotWaiters.push(() => resolve(release)); });
  }

  /**
   * `vscode.prepareCallHierarchy` at `at` within `timeoutMs`, waiting for a prepared-
   * hierarchy slot first (the wait counts toward the deadline). Items it returns hold the
   * slot until `incomingCallsWithin` sends one of their incoming calls; otherwise the slot
   * is released when the server answers.
   * @param {{ uri: unknown, position: unknown }} at @param {number} timeoutMs
   * @param {string} [label] Names the command in a timeout's reason.
   */
  async function prepareItems(at, timeoutMs, label = 'vscode.prepareCallHierarchy') {
    let expired = false;
    /** The slot the listed items hold, once they are listed. @type {{ release: (() => void)|null }} */
    const held = { release: null };
    const start = async () => {
      const release = await takeSlot();
      if (expired) { release(); throw new ServiceError(`${label} timed out`, { retryable: true }); }
      let items;
      try { items = await requestProvider('vscode.prepareCallHierarchy', [at.uri, at.position]); }
      catch (e) { release(); throw e; }
      if (expired || !Array.isArray(items) || !items.length) { release(); return items; }
      for (const item of items) if (isObject(item)) slotOfItem.set(item, release);
      held.release = release;
      return items;
    };
    try { return await withDeadline(start, timeoutMs, label, clock); }
    catch (e) {
      expired = true;
      if (held.release) held.release(); // the items came after all, but to no one
      throw asServiceError(e);
    }
  }

  /** Releases the slot of a prepare whose items' incoming calls will not be asked. */
  const releaseItems = (/** @type {unknown[]} */ items) => {
    for (const item of items) {
      const release = isObject(item) ? slotOfItem.get(item) : undefined;
      if (release) release();
    }
  };

  /**
   * One provider command within `timeoutMs`.
   * @param {string} name @param {unknown[]} args @param {number} timeoutMs
   * @param {string} [label] Names the command in a timeout's reason.
   */
  async function ask(name, args, timeoutMs, label = name) {
    try { return await withDeadline(() => requestProvider(name, args), timeoutMs, label, clock); }
    catch (e) { throw asServiceError(e); }
  }

  /**
   * The editor position of an offset into a head document, read from disk.
   * @param {import('../languages/types').DocRef} doc @param {number} pos
   */
  function editorPosition(doc, pos) {
    const p = offsetToPosition(doc.file, pos);
    if (!p) throw new ServiceError('unreadable');
    return { uri: vscode.Uri.file(doc.file), position: new vscode.Position(p.line, p.character) };
  }

  // Base-side documents are not on disk. Only `documentSymbols` serves them, through a
  // temporary copy (see createVscodeServices); every other base-side question has no
  // answer: `null`, never "nothing".
  /** @param {import('../languages/types').DocRef} doc */
  const unserved = (doc) => doc.side !== 'head';

  /**
   * An editor location or location link as offsets; null when it is malformed.
   * @param {unknown} l @returns {import('../languages/types').ServerLocation|null}
   */
  function toLocation(l) {
    if (!isObject(l)) return null;
    const file = fsPathOf(l.uri || l.targetUri);
    const range = l.range || l.targetSelectionRange || l.targetRange;
    if (!file || !isRange(range)) return null;
    return {
      file,
      start: positionToOffset(file, range.start.line, range.start.character),
      end: positionToOffset(file, range.end.line, range.end.character),
    };
  }

  /**
   * A list of locations; null when the answer is not a list or one entry is malformed: an
   * answer we cannot read whole is no answer.
   * @param {unknown} answer
   */
  function toLocations(answer) {
    if (!Array.isArray(answer)) return null;
    /** @type {import('../languages/types').ServerLocation[]} */
    const out = [];
    for (const l of answer) {
      const location = toLocation(l);
      if (!location) return null;
      out.push(location);
    }
    return out;
  }

  /**
   * A location query at a head document's offset, with the ordinary deadline.
   * @param {string} command @param {import('../languages/types').DocRef} doc @param {number} pos
   */
  async function locationsAt(command, doc, pos) {
    if (unserved(doc)) return null;
    const at = editorPosition(doc, pos);
    return toLocations(await ask(command, [at.uri, at.position], queryTimeoutMs));
  }

  /**
   * The callers in an incoming-calls answer, as CallerRows. A call whose caller's file
   * cannot be read (not on disk, or not a `file:` document, such as a source-generated
   * one) is left out, as its position cannot be converted, and listed by its location: the
   * answer is then `{ rows, unreadable }` (S7b, `LanguageServices.incomingCalls`). A caller
   * in Impact Tree's own base-side copy (under `scratchDir`; a server that opened it, such
   * as Pylance, can list it after it is removed) is left out without being listed. A
   * malformed answer is no answer (null).
   * @param {unknown} calls
   * @returns {import('../engine/caller-contract').CallerRow[]|{ rows: import('../engine/caller-contract').CallerRow[], unreadable: string[] }|null}
   */
  function toCallerRows(calls) {
    if (!Array.isArray(calls)) return null;
    /** @type {import('../engine/caller-contract').CallerRow[]} */
    const rows = [];
    /** @type {string[]} */
    const unreadable = [];
    for (const c of calls) {
      const from = isObject(c) ? c.from : null;
      const uri = isObject(from) ? from.uri : null;
      const notFile = isObject(uri) && typeof uri.scheme === 'string' && uri.scheme !== 'file';
      const f = notFile ? null : fsPathOf(uri);
      // Only the start of the caller's name is used, so only it is required.
      const start = isObject(from) && isObject(from.selectionRange) ? from.selectionRange.start : null;
      if (!isObject(from) || (!f && !notFile) || !isPosition(start) || typeof from.name !== 'string') return null;
      const fromRanges = c.fromRanges === undefined || c.fromRanges === null ? [] : c.fromRanges;
      if (!Array.isArray(fromRanges) || !fromRanges.every(isRange)) return null;
      if (!f) { unreadable.push(String(uri)); continue; }
      if (isOwnCopy(f)) continue;
      const offset = positionToOffset(f, start.line, start.character);
      if (offset == null) { unreadable.push(f); continue; }
      const callSites = fromRanges.map((r) => ({
        start: positionToOffset(f, r.start.line, r.start.character),
        end: positionToOffset(f, r.end.line, r.end.character),
      })).filter((x) => x.start != null);
      rows.push({
        label: from.detail ? `${from.detail}.${from.name}` : from.name,
        file: f, pos: offset, test: isTestFile(repoRoot, f), sites: callSites.length,
        callSites: /** @type {Array<{ start: number, end: number }>} */ (callSites),
      });
    }
    return unreadable.length ? { rows, unreadable } : rows;
  }

  /** Whether `file` (absolute) is under `scratchDir`: one of Impact Tree's base-side copies. @param {string} file */
  function isOwnCopy(file) {
    if (!scratchDir) return false;
    const rel = path.relative(scratchDir, file);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /**
   * Incoming calls of a prepared item. Any list proves the project is loaded.
   * @param {unknown} item @param {number} timeoutMs
   */
  async function incomingCallsWithin(item, timeoutMs) {
    const release = isObject(item) ? slotOfItem.get(item) : undefined;
    const generation = loadGeneration;
    let calls;
    try {
      calls = await withDeadline(() => requestProvider('vscode.provideIncomingCalls', [item], release), timeoutMs, 'vscode.provideIncomingCalls', clock);
    } catch (e) { throw asServiceError(e); }
    // Refused before it was sent (the request cap) or timed out first: the item is done.
    finally { if (release) release(); }
    if (!Array.isArray(calls)) return null;
    if (generation === loadGeneration) callersReady = true;
    return toCallerRows(calls);
  }

  /**
   * Asking once the server answers caller queries: each command gets queryTimeoutMs, and
   * an empty call-hierarchy answer is retried only while the server is not up.
   * @type {import('../languages/types').LanguageServices}
   */
  const warmScope = {
    available,
    documentSymbols,
    async prepareCallHierarchy(doc, pos) {
      if (unserved(doc)) return null;
      const at = editorPosition(doc, pos);
      const maxAttempts = serverWarm ? 1 : retries + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // An answer to a request sent before a reload does not make the reloaded server warm (N1).
        const generation = loadGeneration;
        const items = await prepareItems(at, queryTimeoutMs);
        if (Array.isArray(items) && items.length) { if (generation === loadGeneration) serverWarm = true; return items; }
        if (serverWarm) break;           // the server is up: no hierarchy item for this symbol
        onRetry();
        if (attempt < maxAttempts - 1) await sleep(retryDelayMs * (attempt + 1));
      }
      // Without an item from a server that is up, support for this symbol is unproven.
      if (serverWarm) return [];
      throw new ServiceError('language server not ready', { retryable: true });
    },
    incomingCalls: (item) => incomingCallsWithin(item, queryTimeoutMs),
    references,
    implementations: (doc, pos) => locationsAt('vscode.executeImplementationProvider', doc, pos),
    definitions: (doc, pos) => locationsAt('vscode.executeDefinitionProvider', doc, pos),
  };

  /**
   * Asking while the server is loading: one deadline, `budgetMs`, for the whole caller
   * query, polling until the file has a hierarchy item (a server that is not up answers
   * none). The clock starts when the scope is made, just before its query runs.
   * @param {number} budgetMs
   * @returns {import('../languages/types').LanguageServices}
   */
  function coldScope(budgetMs) {
    const started = clock.now();
    const left = () => budgetMs - (clock.now() - started);
    return {
      ...warmScope,
      async prepareCallHierarchy(doc, pos) {
        if (unserved(doc)) return null;
        const at = editorPosition(doc, pos);
        for (let attempt = 1; left() > 0; attempt++) {
          const generation = loadGeneration;
          const items = await prepareItems(at, left());
          if (Array.isArray(items) && items.length) { if (generation === loadGeneration) serverWarm = true; return items; }
          if (serverWarm) return [];
          onRetry();
          await sleep(Math.min(250 * attempt, 2000, left()));
        }
        throw new ServiceError(`language server not ready after ${Math.round(budgetMs / 1000)} s`, { retryable: true });
      },
      incomingCalls: (item) => incomingCallsWithin(item, Math.max(1, left())),
    };
  }

  /**
   * One caller query (see LanguageServices.callerQuery). Warm: `run` asks at once with the
   * ordinary deadlines. Cold: it waits for the cold queries before it, then asks through a
   * scope bounded by coldQueryTimeoutMs and what is left of coldBudgetMs; the turn is
   * released when `run` settles. Inside `run`, ask through the scope it is given: the
   * top-level methods do not apply the cold phase.
   * @template T
   * @param {(scope: import('../languages/types').LanguageServices) => Promise<T>} run
   * @returns {Promise<T>}
   */
  async function callerQuery(run) {
    if (!coldPhase()) return run(warmScope);
    const startedAnalysis = analysis;
    /** @type {() => void} */
    let release = () => {};
    /** @type {Promise<void>} */
    const turn = new Promise((resolve) => { release = () => resolve(); });
    const before = coldTurn;
    coldTurn = turn;
    try {
      await before;
      // A new analysis began while this waited: its answer would be dropped, so ask nothing.
      if (startedAnalysis !== analysis) throw new ServiceError('caller query belongs to an earlier analysis');
      // The server came up while this query waited: let the next one go at once.
      if (!coldPhase()) { release(); return await run(warmScope); }
      const t = clock.now();
      try {
        return await run(coldScope(Math.min(coldQueryTimeoutMs, coldBudgetMs - coldSpentMs)));
      } finally {
        coldSpentMs += clock.now() - t;
        if (callersReady) trace(`language server answered caller queries after ${coldSpentMs}ms of cold queries`);
      }
    } finally {
      release();
    }
  }

  /**
   * Whether the editor knows the language. Whether its server answers is learned from the
   * queries themselves.
   * @param {string} languageId
   * @returns {Promise<{ ok: true }|{ ok: false, reason: string }>}
   */
  async function available(languageId) {
    if (!vscode.languages) return { ok: false, reason: 'the editor does not list its languages' };
    const known = await vscode.languages.getLanguages();
    return Array.isArray(known) && known.includes(languageId)
      ? { ok: true }
      : { ok: false, reason: `the editor has no support for ${languageId} installed` };
  }

  /**
   * The symbols of a document, as ServerSymbols with offsets and LSP kind numbers (the
   * editor's `SymbolKind` is the LSP number minus one). A head document is asked about
   * as it is on disk; a base one through a temporary copy of its `text` (see
   * createVscodeServices), its offsets converted against that `text`. VS Code's answer
   * objects carry both forms (a `location` holding the whole declaration, and `range` /
   * `selectionRange`); the hierarchical ranges are used whenever present, since only
   * `selectionRange` is the name callers are asked at. An answer in the flat
   * `SymbolInformation` form alone uses its location's range for both ranges. A malformed
   * answer is no answer. The tree is walked with an explicit stack; its size is the
   * answer's.
   * @param {import('../languages/types').DocRef} doc
   * @returns {Promise<import('../languages/types').ServerSymbol[]|null>}
   */
  async function documentSymbols(doc) {
    if (doc.side === 'base') return baseDocumentSymbols(doc);
    if (unserved(doc)) return null;
    if (!offsetToPosition(doc.file, 0)) throw new ServiceError('unreadable');
    const answer = await askSymbols(doc.file);
    return toServerSymbols(answer, (line, character) => positionToOffset(doc.file, line, character));
  }

  /**
   * The provider's answer for a file's symbols. VS Code answers `undefined` both when no
   * provider is registered yet (the language's extension is still starting its server)
   * and when the file has no symbols. So until this kind of file has had a list once, an
   * `undefined` is "not ready": it is asked again, waiting 250 ms × attempt (at most 2 s)
   * between tries, all within `coldQueryTimeoutMs`; when that runs out the request
   * rejects, retryable, and the file is reported as not analysed, never as having no
   * symbols. Once a list has come, `undefined` means no symbols: `[]`. A file with no
   * symbols asked before any list has come waits until another file's answer arrives or
   * the time runs out.
   * @param {string} file Absolute path.
   * @returns {Promise<unknown>}
   */
  async function askSymbols(file) {
    const kind = path.extname(file).toLowerCase();
    const uri = vscode.Uri.file(file);
    if (symbolsAnsweredFor.has(kind)) {
      const answer = await ask('vscode.executeDocumentSymbolProvider', [uri], queryTimeoutMs);
      return answer === undefined ? [] : answer;
    }
    const started = clock.now();
    const left = () => coldQueryTimeoutMs - (clock.now() - started);
    for (let attempt = 1; ; attempt++) {
      const answer = await ask('vscode.executeDocumentSymbolProvider', [uri], Math.max(1, left()));
      if (Array.isArray(answer)) { symbolsAnsweredFor.add(kind); return answer; }
      // Anything but `undefined` is a malformed answer: `toServerSymbols` makes it no answer.
      if (answer !== undefined) return answer;
      // Another file of this kind got its list while this one waited: the server is up.
      if (symbolsAnsweredFor.has(kind)) return [];
      if (left() <= 0) {
        throw new ServiceError(`the language server listed no symbols within ${Math.round(coldQueryTimeoutMs / 1000)} s; it may still be starting`, { retryable: true });
      }
      onRetry();
      await sleep(Math.min(250 * attempt, 2000, left()));
    }
  }

  /**
   * A base document's symbols, through a temporary copy (see createVscodeServices).
   * @param {import('../languages/types').DocRef} doc
   * @returns {Promise<import('../languages/types').ServerSymbol[]|null>}
   */
  async function baseDocumentSymbols(doc) {
    if (!scratchDir) return null;
    const { text } = doc;
    if (typeof text !== 'string') throw new ServiceError('a base-side document needs its text');
    if (text.length > MAX_BASE_TEXT_CHARS) {
      throw new ServiceError(`its base version has ${text.length} characters, above the ${MAX_BASE_TEXT_CHARS} a temporary copy may have`);
    }
    /** @type {string} */
    let dir;
    try {
      await fs.promises.mkdir(scratchDir, { recursive: true });
      dir = await fs.promises.mkdtemp(path.join(scratchDir, BASE_COPY_PREFIX));
    } catch (e) {
      throw new ServiceError(`could not create a temporary copy of its base version: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    try {
      const copy = path.join(dir, path.basename(doc.file));
      try { await fs.promises.writeFile(copy, text, 'utf8'); }
      catch (e) {
        throw new ServiceError(`could not write a temporary copy of its base version: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
      return toServerSymbols(await askSymbols(copy), offsetsInText(text));
    } finally {
      // A failed removal leaves a copy for the next window's sweep; the answer stands.
      await fs.promises.rm(dir, { recursive: true, force: true })
        .catch((e) => trace(`could not remove the temporary base-side copy ${dir}: ${e && e.message}`));
    }
  }

  /**
   * A document-symbol answer as ServerSymbols; null when it is not a list or malformed.
   * @param {unknown} answer
   * @param {(line: number, character: number) => number|null} offsetOf
   * @returns {import('../languages/types').ServerSymbol[]|null}
   */
  function toServerSymbols(answer, offsetOf) {
    if (!Array.isArray(answer)) return null;
    /** @param {{ start: { line: number, character: number }, end: { line: number, character: number } }} r */
    const offsets = (r) => {
      const start = offsetOf(r.start.line, r.start.character);
      const end = offsetOf(r.end.line, r.end.character);
      return start == null || end == null ? null : { start, end };
    };
    /** @type {import('../languages/types').ServerSymbol[]} */
    const roots = [];
    /** @type {Array<{ raw: unknown, into: import('../languages/types').ServerSymbol[] }>} */
    const stack = answer.map((raw) => ({ raw, into: roots })).reverse();
    while (stack.length) {
      const { raw, into } = /** @type {{ raw: unknown, into: import('../languages/types').ServerSymbol[] }} */ (stack.pop());
      if (!isObject(raw) || typeof raw.name !== 'string' || !Number.isInteger(raw.kind)) return null;
      const hierarchical = isRange(raw.range) && isRange(raw.selectionRange);
      const flat = isObject(raw.location) ? raw.location.range : undefined;
      const rawRange = hierarchical ? raw.range : flat;
      const rawSelection = hierarchical ? raw.selectionRange : flat;
      if (!isRange(rawRange) || !isRange(rawSelection)) return null;
      const range = offsets(rawRange);
      const selectionRange = offsets(rawSelection);
      if (!range || !selectionRange) return null;
      /** @type {import('../languages/types').ServerSymbol} */
      const symbol = {
        name: raw.name, detail: typeof raw.detail === 'string' ? raw.detail : '',
        kind: raw.kind + 1, range, selectionRange, children: [],
      };
      into.push(symbol);
      const children = Array.isArray(raw.children) ? raw.children : [];
      for (let i = children.length - 1; i >= 0; i--) stack.push({ raw: children[i], into: symbol.children });
    }
    return roots;
  }

  /**
   * References at a head document's offset. A non-empty list proves the server is up.
   * @param {import('../languages/types').DocRef} doc @param {number} pos
   */
  async function references(doc, pos) {
    const key = `${doc.side}:${doc.file}#${pos}`;
    const known = referencesAsked.get(key);
    // A query still running is shared only with one asked while the server was in the same
    // state: an empty list asked of a loading server is not trusted by its callers (they
    // retry), so a caller asking once the server is up must not be handed it.
    let answer = known && (known.settled || known.warm === serverWarm) ? known.asked : null;
    if (!answer) {
      const asked = locationsAt('vscode.executeReferenceProvider', doc, pos);
      const entry = { asked, warm: serverWarm, settled: false };
      answer = asked;
      if (referencesAsked.size < MAX_CACHED_REFERENCES || referencesAsked.has(key)) referencesAsked.set(key, entry);
      // After a reset (beginAnalysis, expectReload) the entry is already gone, or another's.
      const forget = () => { if (referencesAsked.get(key) === entry) referencesAsked.delete(key); };
      // Kept only when trusted: a list, and non-empty or asked of a server that was up (an
      // empty list from a loading server is retried by its callers). A failure is never kept.
      const generation = loadGeneration;
      asked.then((locations) => {
        // A list asked before a reload says nothing about the reloading server.
        if (Array.isArray(locations) && locations.length && generation === loadGeneration) serverWarm = true;
        if (Array.isArray(locations) && (locations.length || entry.warm)) entry.settled = true;
        else forget();
      }, forget);
    }
    const locations = await answer;
    return Array.isArray(locations) ? locations.slice() : locations;
  }

  // The first query pays for the language server loading the whole project (tens of
  // seconds on a large one). Concurrent queries all block behind it and each reports the
  // full wait. Warming up explicitly means that cost is paid once, ideally before the
  // user asks for anything. Warm means a caller query answered (`callersReady`), not only
  // a hierarchy item: an item needs one parsed file, the callers need the project.
  /**
   * @param {import('../languages/types').DocRef} doc @param {number} pos
   * @param {{ timeoutMs?: number }} [options] Total elapsed-time budget, 1..120000 ms.
   * @returns {Promise<boolean>} Whether the server answered a caller query in time.
   */
  async function warmUp(doc, pos, { timeoutMs = 15000 } = {}) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new RangeError('warm-up timeout must be 1..120000 ms');
    if (callersReady) return true;
    if (unserved(doc)) return false;
    const started = clock.now();
    const left = () => timeoutMs - (clock.now() - started);
    let attempt = 0;
    while (left() > 0) {
      const p = offsetToPosition(doc.file, pos);
      if (!p) return false;
      const at = { uri: vscode.Uri.file(doc.file), position: new vscode.Position(p.line, p.character) };
      const generation = loadGeneration;
      try {
        const items = await prepareItems(at, left(), 'language-server warm-up');
        if (Array.isArray(items) && items.length && left() > 0) {
          if (generation === loadGeneration) serverWarm = true;
          const sent = () => releaseItems(items);
          try { await withDeadline(() => requestProvider('vscode.provideIncomingCalls', [items[0]], sent), left(), 'language-server warm-up', clock); }
          finally { sent(); }
          // A reload began while this was asked (review S2): the answer proves nothing about
          // the reloaded projects; warm again within what is left.
          if (generation === loadGeneration) {
            callersReady = true;
            trace(`language server warm after ${clock.now() - started}ms`);
            return true;
          }
          trace('language-server warm-up: answered from before a reload; asking again');
        }
        if (Array.isArray(items)) releaseItems(items);
      } catch { /* server still starting */ }
      attempt++;
      if (left() > 0) await sleep(Math.min(250 * attempt, 2000, left()));
    }
    trace(`language server did not warm within ${timeoutMs}ms`);
    return false;
  }

  /**
   * The workspace symbols named `query` (`vscode.executeWorkspaceSymbolProvider`), as their
   * name and file: C#'s load check (review S6) asks for one type of another project. Null
   * when the request fails or times out: no evidence either way. Never rejects.
   * @param {string} query @param {number} [timeoutMs]
   * @returns {Promise<Array<{ name: string, file: string }>|null>}
   */
  async function workspaceSymbols(query, timeoutMs = queryTimeoutMs) {
    try {
      const found = await ask('vscode.executeWorkspaceSymbolProvider', [query], timeoutMs);
      if (!Array.isArray(found)) return null;
      return found.filter((x) => isObject(x) && x.location && x.location.uri && typeof x.location.uri.fsPath === 'string')
        .map((x) => ({ name: String(x.name), file: x.location.uri.fsPath }));
    } catch (e) {
      trace(`workspace symbols for "${query}" failed: ${e && /** @type {any} */ (e).message}`);
      return null;
    }
  }

  return {
    ...warmScope,
    callerQuery,
    warmUp,
    workspaceSymbols,
    isWarm: () => callersReady,
    isServerWarm: () => serverWarm,
    forgetReferences() { referencesAsked.clear(); },
    expectReload() {
      loadGeneration++;
      serverWarm = false;
      callersReady = false;
      coldSpentMs = 0;
      referencesAsked.clear();
    },
    beginAnalysis() {
      analysis++;
      coldSpentMs = 0;
      referencesAsked.clear();
    },
  };
}

module.exports = {
  createVscodeServices, sweepBaseCopies, ServiceError, MAX_OUTSTANDING_REQUESTS, MAX_PREPARED_HIERARCHIES, MAX_BASE_TEXT_CHARS, STALE_BASE_COPY_MS,
};
