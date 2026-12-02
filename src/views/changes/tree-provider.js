// @ts-check
'use strict';
const { callerChangeId } = require('../../agent/agent-notes');
const { nodeId } = require('../../session/review-state');
const { prQuery } = require('../../diff-editor/pr-documents');
const { viewStateOf } = require('./view-state');
const models = require('./tree-row-models');
const reviewTree = require('./review-tree-model');
const { groupCallerRowsByFile } = require('./tree-grouping');
const { foldFileRows, markFirstPathOpen } = require('./folder-tree');
const cardOrder = require('./card-order');
const { NO_AGENT_REVIEW } = require('../../agent/agent-review');
const { renderTreeItem } = require('./tree-item-renderer');
const threadsModel = require('./review-threads');
const { buildFeedbackGroup, renderFeedbackItem, buildRoundGroup, renderRoundItem } = require('../../feedback/feedback-tree');

/** @typedef {import('./tree-row-models').TreeRow} TreeRow */
/** @typedef {import('./tree-row-models').DecorationRequest} DecorationRequest */
/** @typedef {import('../../engine/caller-contract').CallerRow} CallerRow */
/**
 * The session state the provider reads; null before the first analysis. `source` is what
 * is being reviewed (a local mode, a PR preview or a checked-out PR).
 * @typedef {{
 *   result: any, rowDetail?: string, iconMode?: string, source?: { kind: string, pr?: { number: number } },
 *   rel: (file: string) => string, absPath?: ((relPath: string) => string)|null,
 *   classifyCallSiteUpdates?: (file: string, callSites: Array<{ start: number, end: number }>) => { updated: object[], untouched: object[], unknown: object[] },
 *   changedKeys?: Set<string>,
 * }} ProviderState
 */
/**
 * What the provider needs of a caller resolver. `incomingWithStatus` is optional: a
 * resolver without it cannot say whether its search finished.
 * @typedef {{
 *   incoming: (file: string, pos: number, withTests?: boolean) => Promise<CallerRow[]>,
 *   incomingWithStatus?: (file: string, pos: number, withTests?: boolean) => Promise<import('../../engine/caller-contract').CallerAnswer>,
 * }} CallerResolver
 */

/**
 * Review progress is separate from analysis/filter invalidation. IDs include changed
 * counting rows and their file parents; filePaths includes only changed functions.
 * @typedef {{ readonly analysisId: number, readonly changedIds: readonly string[], readonly filePaths: readonly string[] }} ReviewProgress
 */

// The view is file first: one row per changed file, worst first, holding that file's
// changes; under a change, its callers and what is known of its tests. In the tree layout
// (`getLayout`) the file rows are folded into folder rows, ranked the same way; the folding
// is presentation only, over the same file rows, so ticks, counts, filters and the walk
// read the flat rows in both layouts. A caller row
// resolves its own callers on expand. That laziness is the whole reason the extension
// is cheap where the CLI is not: the CLI pre-walked 152 positions (123s); a reviewer
// expands maybe a dozen.
//
// The provider owns what has a lifetime: reading the view state, scheduling caller
// queries, checking that their answers still belong to the current analysis, and
// publishing decorations. Rows are built by pure functions (review-tree-model,
// tree-row-models, tree-grouping) and rendered by tree-item-renderer.

// `getAnalysisId` and `isCurrentAnalysis` come from the session: rows and decorations
// belong to the analysis that was current when they were requested. Without a session
// every request is current.
//
// Longer than the 70-line review trigger only because it is a factory: its length is
// the closures it defines over the injected dependencies, each well under 30 lines.
/**
 * @param {any} vscode
 * @param {{
 *   getState: () => ProviderState|null, resolver: CallerResolver, isBusy?: () => boolean,
 *   decorate?: ReturnType<typeof import('../../diff-editor/decorations').createDecorationProvider>|null,
 *   getPhase?: () => string,
 *   review?: ReturnType<typeof import('../../session/review-state').createReviewState>|null,
 *   getAnalysisId?: () => number, isCurrentAnalysis?: (analysisId: number) => boolean,
 *   getThreads?: () => import('./review-threads').ThreadsView,
 *   viewedOf?: (relPath: string, allTicked: boolean) => import('./tree-item-renderer').ViewedNote|null,
 *   getRepoStatus?: () => import('./view-state').RepoStatus,
 *   getFeedbackDrafts?: () => readonly import('../../feedback/feedback-drafts').FeedbackItem[],
 *   getFeedbackRound?: () => import('../../feedback/feedback-round-view').RoundView|null,
 *   getLayout?: () => 'flat'|'tree',
 *   getAgentNotes?: () => import('../../agent/agent-notes').AgentNotes|null,
 *   getAgentReview?: () => import('../../agent/agent-review').AgentReview,
 *   getCards?: () => { clusters?: any[], sweeps?: any[], seams?: any[] }|null,
 *   getOrder?: () => 'files'|'cards',
 * }} deps `getThreads` is what is known of the review threads of the pull request under
 *   review (`threadsViewOf` of the review store); a review without one has none. Call
 *   `threadsChanged` whenever its answer may have changed. `viewedOf` says what a file row
 *   shows about GitHub's viewed mark; read at render time. `getRepoStatus` says whether the
 *   window has a folder and a repository, which decides the empty states.
 *   `getFeedbackDrafts` lists the feedback drafts, shown as the "Feedback to send" group at
 *   the top; call `feedbackChanged` whenever its answer changes. `getFeedbackRound` is what
 *   happened to the last sent round, shown as the "Feedback round N" group above it; call
 *   `feedbackChanged` whenever it changes too. `getLayout` says how the file rows are laid
 *   out, read on each root read: `flat` (the default) lists them, `tree` folds them into
 *   folders; call `refresh('layout')` when its answer changes. `getAgentNotes` is what the user's
 *   agent said about the changes, or null; call `agentChanged` whenever its answer changes.
 *   `getAgentReview` is the rest of what the agent said (gate G15): the attention set, its
 *   cards, the hand-off's state; the attention set joins the engine's verdicts in every count
 *   and filter. `getCards` is the engine's cards of the shown review, null when cards are
 *   off or not yet built. `getOrder` is the order the reviewer chose, `files` (the default)
 *   or `cards`: the By card order is used only while the review has cards (`hasCards`); call
 *   `refresh('order')` when either answer changes.
 */
function createTreeProvider(vscode, {
  getState, resolver, isBusy = () => false, decorate = null, getPhase = () => 'ready', review = null,
  getAnalysisId = () => 0, isCurrentAnalysis = () => true, getThreads = () => threadsModel.NO_THREADS,
  viewedOf = () => null, getRepoStatus = () => 'ok', getFeedbackDrafts = () => [], getFeedbackRound = () => null,
  getLayout = () => 'flat', getAgentNotes = () => null, getAgentReview = () => NO_AGENT_REVIEW, getCards = () => null,
  getOrder = () => 'files',
}) {
  // The "Feedback to send" group: one row object for the provider's life, so a drafts change
  // can repaint it alone (`feedbackChanged`); its text is refreshed each time the root is
  // read. Shown above everything else whenever there is a draft, whatever the view state:
  // a draft must never be hidden by an analysis running or failing. Its children are built
  // on each read and their parent recorded here. Owner: this provider; garbage with it.
  /** @type {TreeRow} */
  const feedbackGroupRow = { type: 'feedbackGroup', label: '', desc: '' };
  /** @type {WeakMap<TreeRow, TreeRow>} */
  const feedbackParents = new WeakMap();
  // Whether the root the view last read had the group, so a drafts change knows whether
  // the group appears or goes (the root repaints) or only changes (the group repaints).
  let feedbackShown = false;
  /** @returns {TreeRow|null} The group row with its current text, or null with no drafts. */
  const feedbackRoot = () => {
    const group = buildFeedbackGroup(getFeedbackDrafts());
    if (!group) return null;
    feedbackGroupRow.label = group.label;
    feedbackGroupRow.desc = group.desc;
    return feedbackGroupRow;
  };
  // The "Feedback round N" group, kept like the drafts group: one row object, its text
  // refreshed on each root read, children rebuilt on each read. Owner: this provider.
  /** @type {TreeRow} */
  const roundGroupRow = { type: 'feedbackRound', label: '', desc: '' };
  let roundShown = false;
  /** @returns {TreeRow|null} */
  const roundRoot = () => {
    const group = buildRoundGroup(getFeedbackRound());
    if (!group) return null;
    roundGroupRow.label = group.label;
    roundGroupRow.desc = group.desc;
    roundGroupRow.relPath = group.relPath;
    return roundGroupRow;
  };
  /** @returns {TreeRow[]} */
  const roundChildren = () => {
    const group = buildRoundGroup(getFeedbackRound());
    const rows = /** @type {TreeRow[]} */ (/** @type {unknown} */ (group ? group.children : []));
    for (const row of rows) feedbackParents.set(row, roundGroupRow);
    return rows;
  };
  /** @returns {TreeRow[]} */
  const feedbackChildren = () => {
    const group = buildFeedbackGroup(getFeedbackDrafts());
    const rows = group ? group.children : [];
    for (const row of rows) feedbackParents.set(row, feedbackGroupRow);
    return rows;
  };
  /** @param {TreeRow} n */
  const idOf = (n) => review?.id ? review.id(n) : nodeId(n);
  // The review ids a row's checkbox stands for; none for a row without a checkbox.
  /** @param {TreeRow} n @returns {string[]} */
  const tickIdsOf = (n) => /** @type {string[]} */ (reviewTree.collectTickTargets(n).map(idOf).filter(Boolean));
  // A file's checkbox is reviewed exactly when all its rows are, so unticking one change
  // inside it unticks the file too.
  /** @param {TreeRow} n */
  const checkedOf = (n) => {
    if (!review) return null;
    const ids = tickIdsOf(n);
    return ids.length ? review.remaining(ids) === 0 : null;
  };
  // Read at render time, so a settings change shows on the next refresh.
  const viewOf = () => {
    const st = getState();
    const order = effectiveOrder();
    return {
      rowDetail: (st && st.rowDetail) || 'hover',
      iconMode: (st && st.iconMode) || 'symbol',
      checkedOf,
      threadCountsOf,
      viewedOf,
      // The folders of the tree layout belong to the Files order; "Other changes" lists its files flat.
      layout: /** @type {'flat'|'tree'} */ (getLayout() === 'tree' && order === 'files' ? 'tree' : 'flat'),
      order,
      agentAttention: attentionSet(),
      cardTooltipOf: (/** @type {TreeRow} */ row) => cardOrder.cardTooltipLines(row.card, { result: st && st.result, cards: getCards() }),
      ...agentView(st),
    };
  };
  /**
   * The agent's notes as the renderer reads them: a change row by its change id, a direct
   * caller (one level under its change) by the change it calls and its own label.
   * @param {any} st The session state.
   */
  const agentView = (st) => {
    const notes = getAgentNotes() || getAgentReview().notes;
    if (!notes) return {};
    const rel = st && st.rel ? st.rel : null;
    return {
      agentOf: (/** @type {TreeRow} */ row) => (row.finding ? notes.change(`${row.finding.relPath}#${row.finding.namePos}`) : null),
      agentHowOf: (/** @type {TreeRow} */ row) => (Array.isArray(row.path) && row.path.length === 1 ? notes.how(callerChangeId(row.path[0], rel), row.label) : null),
    };
  };
  // file:///path#offset — unique per symbol so decorations do not collide, while the
  // icon theme still matches on the extension.
  // Tier A must NOT use a file:// URI. The editor's git decoration provider keys on
  // those and paints the worktree status (U for untracked, M for a local edit) on
  // top of the PR status. A non-file scheme is invisible to git, so the only badge
  // is the one we register from the pull request.
  /**
   * @param {string} file
   * @param {number|string|null} pos An offset, or a name for a row that has none (`outside`).
   */
  const uriFor = (file, pos) => {
    if (!file) return null;
    const st = getState();
    let u;
    if (st && st.result && st.result.tierA && st.rel) {
      const rel = String(st.rel(file) || file).replace(/\\/g, '/').replace(/^\/+/, '');
      // An identity for the row's icon and badge; no command opens it, so it does not
      // need the file's old path or status that a tab's address carries.
      u = vscode.Uri.from({ scheme: 'impacttree-pr', path: `/${rel}`, query: prQuery(st.result, 'head') });
    } else {
      u = vscode.Uri.file(file);
    }
    return pos == null ? u : u.with({ fragment: String(pos) });
  };
  // Registers a row's decoration only while the analysis it was built for is current.
  /**
   * @param {number} analysisId
   * @param {any} uri
   * @param {string|undefined} status
   * @param {string} tooltip
   * @param {boolean} [tint] False for the badge without the label colour.
   */
  const mark = (analysisId, uri, status, tooltip, tint = true) => {
    if (decorate && uri && isCurrentAnalysis(analysisId)) decorate.register(uri, { status, tooltip, tint });
    return uri;
  };
  /**
   * @param {number} analysisId
   * @param {DecorationRequest[]} requests
   */
  const publishDecorations = (analysisId, requests) => {
    for (const d of requests) mark(analysisId, d.uri, d.status, d.tooltip, d.tint);
  };
  let disposed = false;
  // One provider-owned timer batches all row reads in this event-loop turn. Disposal
  // cancels it; the decoration provider filters unchanged values and scopes the event.
  /** @type {NodeJS.Timeout|null} */
  let decorationTimer = null;
  const scheduleDecorationFlush = () => {
    if (disposed || !decorate || decorationTimer !== null) return;
    // wall-clock: next-turn — batches this turn's decoration reads into one flush
    decorationTimer = setTimeout(() => { decorationTimer = null; decorate.flush(); }, 0);
  };
  const _emitter = new vscode.EventEmitter();
  const presentation = new vscode.EventEmitter();
  const progress = new vscode.EventEmitter();
  // Fires when what the user's agent said changed (stored, undone, toggled): rows and lenses repaint.
  const agentEvents = new vscode.EventEmitter();
  const threadEvents = new vscode.EventEmitter();
  // The file rows the view was last given at the root, so a thread change can tell whether
  // the `threads` filter now shows other files. Null until the root is read.
  /** @type {TreeRow[]|null} */
  let shownRoots = null;
  // What was known of the threads when the rows were last painted for them: a change of
  // it (loaded, failed, dropped) changes every row's counts.
  /** @type {string} */
  let paintedThreads = getThreads().status;
  // The filter the reviewer chose. Held for the window only: it is not persisted, so a new
  // window opens on everything.
  /** @type {import('./review-tree-model').ReviewFilter} */
  let filter = 'all';
  /** @param {TreeRow} row */
  const isReviewed = (row) => checkedOf(row) === true;

  // Cache: the file rows built from the shown result, and the parent of every row handed
  // out under them. Owner: this provider. Key: the analysis id and the result object; a
  // build depends on nothing else, because ticks are read at render time through
  // `checkedOf`. Invalidation: replaced by the next read after either part of the key
  // changes, so until then it holds the previous result; the parents are a WeakMap, so
  // a row nobody holds anymore is not kept. Disposal: garbage with the provider; the rows
  // hold no resource, and their decorations belong to the decoration provider. Rows
  // handed to consumers are borrowed: only this provider may change their UI metadata.
  /** @type {{ analysisId: number, result: any, rows: TreeRow[], decorations: DecorationRequest[], parents: WeakMap<TreeRow, TreeRow>, childIds: WeakMap<TreeRow, string> }|null} */
  let built = null;
  // The folding of the last root read: the folder each folder or file row sits under. A
  // folder has no checkbox, so no tick is addressed to one. Owner: this provider.
  // Replaced whole on every root read, so a flat read leaves no folder parent behind and a
  // reveal in the flat list never climbs into a folder of an earlier tree read. Garbage
  // with the provider.
  /** @type {{ parents: WeakMap<TreeRow, TreeRow> }} */
  let folded = { parents: new WeakMap() };
  // The calm state's container (gate G14) of the last root read: the "Browse all N changes"
  // row, and the rows it holds (the file rows, or their root folders in the tree layout),
  // each of which has it as its parent. It exists only while the filter is `all` and
  // nothing needs attention; the file rows themselves are the canonical ones of `built`, so
  // ticks, counts, filters and the walk never see the container. Owner: this provider.
  // Replaced whole on every root read, so a read without the calm state leaves no browse
  // parent behind. Garbage with the provider.
  /** @type {{ row: TreeRow|null, parents: WeakMap<TreeRow, TreeRow> }} */
  let browsed = { row: null, parents: new WeakMap() };
  // The By card order's groups of the last root read: the card or "Other changes" container
  // each counting row (and each file row held whole by the container) sits under. Owner: this
  // provider. Replaced whole on every root read, so a read in the Files order leaves no card
  // parent behind and a reveal never climbs into a card of an earlier read. Garbage with the
  // provider.
  /** @type {{ parents: WeakMap<TreeRow, TreeRow>, groups: TreeRow[] }} */
  let carded = { parents: new WeakMap(), groups: [] };
  // Cache: the groups of the By card order built from the shown rows. Owner: this provider.
  // Key: the built rows, the engine's cards, and the agent's cards and attention set (each
  // an object the owner of the answer replaces when it changes). Invalidation: replaced by
  // the next read after any part of the key changes. Disposal: garbage with the provider.
  /** @type {{ rows: TreeRow[], cards: any, agentCards: any, attention: any, value: ReturnType<typeof cardOrder.buildCardGroups> }|null} */
  let groupsCache = null;
  // Cache: which row each review thread belongs to, per file. Owner: this provider. Key:
  // the file rows (`built`) and the threads array the store's model holds; the store
  // replaces the model on every load, so a new array is new data. Invalidation: dropped
  // when either part of the key changes; files are filled in on first read. Disposal:
  // garbage with the provider.
  /** @type {{ rows: TreeRow[], threads: readonly import('../../github/pr-review-data').ReviewThread[], byFile: Map<TreeRow, Map<TreeRow, import('../../github/pr-review-data').ReviewThread[]>> }|null} */
  let threadIndex = null;
  /**
   * The review threads of a row of the shown result: for a file row every thread of its
   * path, for a change or outside row those on its lines (`assignFileThreads`).
   * @param {TreeRow} row
   * @returns {import('../../github/pr-review-data').ReviewThread[]|null} Null when the threads are not
   *   known (no pull request review, loading, failed) or the row is not of the shown result.
   */
  function threadsOfRow(row) {
    const view = getThreads();
    const state = shownState();
    if (view.status !== 'ready' || !state) return null;
    const current = builtFor(state);
    const file = current.parents.get(row) || row;
    if (!current.rows.includes(file)) return null;
    if (!threadIndex || threadIndex.rows !== current.rows || threadIndex.threads !== view.threads) {
      threadIndex = { rows: current.rows, threads: view.threads, byFile: new Map() };
    }
    let rows = threadIndex.byFile.get(file);
    if (!rows) {
      rows = threadsModel.assignFileThreads(file, view.threads);
      threadIndex.byFile.set(file, rows);
    }
    return rows.get(row) || [];
  }
  /** @param {TreeRow} row @returns {import('./review-threads').ThreadCounts|null} */
  function threadCountsOf(row) {
    const threads = threadsOfRow(row);
    return threads ? threadsModel.countThreads(threads) : null;
  }
  /** @type {import('./review-tree-model').OpenThreadsOf} */
  const openThreadsOf = (row) => { const counts = threadCountsOf(row); return counts ? counts.open : null; };

  /** @returns {import('./review-tree-model').AgentAttention} The change ids the agent named, empty with no result shown. */
  const attentionSet = () => getAgentReview().attention;
  /**
   * Whether the shown review has cards the By card order can draw: cards are on and built, there
   * are enough changes for them to say more than a list, and at least one card or sweep exists.
   * @returns {boolean}
   */
  function hasCards() {
    const state = shownState();
    const cards = getCards();
    if (!state || !cards) return false;
    const changes = (state.result.allChanged || []).length + (state.result.deleted || []).length;
    return changes >= cardOrder.MIN_CHANGES_FOR_CARDS && (cards.clusters || []).length + (cards.sweeps || []).length > 0;
  }
  /** @returns {'files'|'cards'} The order the next root read uses: the chosen one, unless there are no cards to draw. */
  const effectiveOrder = () => (getOrder() === 'cards' && hasCards() ? 'cards' : 'files');
  /**
   * The By card order's groups of the shown rows.
   * @param {ReturnType<typeof builtFor>} current
   */
  function groupsOf(current) {
    const agent = getAgentReview();
    const cards = getCards();
    if (groupsCache && groupsCache.rows === current.rows && groupsCache.cards === cards
      && groupsCache.agentCards === agent.cards && groupsCache.attention === agent.attention) return groupsCache.value;
    const value = cardOrder.buildCardGroups(current.rows, cardOrder.orderCardsOf(cards, agent.cards), agent.attention);
    groupsCache = { rows: current.rows, cards, agentCards: agent.cards, attention: agent.attention, value };
    return value;
  }
  /**
   * The groups to walk, in the order the By card order shows them.
   * @param {ReturnType<typeof builtFor>} current
   * @returns {TreeRow[]}
   */
  function walkGroups(current) {
    const made = groupsOf(current);
    return made.others ? [...made.groups, made.others] : made.groups;
  }
  /**
   * The rows to walk for next/previous unreviewed: the file rows, or the groups of the By card order.
   * @param {ReturnType<typeof builtFor>} current
   * @returns {TreeRow[]}
   */
  const walkRows = (current) => (effectiveOrder() === 'cards' ? walkGroups(current) : current.rows);
  /**
   * The file rows of the shown result, built once per analysis and result.
   * @param {ProviderState} state
   */
  function builtFor(state) {
    const analysisId = getAnalysisId();
    if (built && built.analysisId === analysisId && built.result === state.result) return built;
    const made = reviewTree.buildFileRows(state.result, { uriOf: uriFor, absPath: state.absPath });
    const parents = new WeakMap();
    for (const file of made.rows) for (const row of file.rows || []) parents.set(row, file);
    built = { analysisId, result: state.result, rows: made.rows, decorations: made.decorations, parents, childIds: new WeakMap() };
    return built;
  }
  // The state of a review that is shown, or null while a placeholder row or nothing is.
  const shownState = () => {
    const state = getState();
    return !state || !state.result || models.buildPlaceholderRows({ phase: getPhase(), busy: isBusy(), state, repo: getRepoStatus() }) ? null : state;
  };
  // The state whose summary line the view shows: a review that is shown, or an analysis
  // that found nothing changed. The latter has no rows (its welcome screen speaks), but its
  // mode and base are still worth a line, and the tree view's message is where they go.
  const summaryState = () => {
    const state = getState();
    if (!state || !state.result) return null;
    const view = viewStateOf({ repo: getRepoStatus(), phase: getPhase(), busy: isBusy(), state });
    return view === 'shown' || view === 'nothingChanged' ? state : null;
  };
  /**
   * Remembers where rows came from, so `getParent` can answer for rows built on demand.
   * @param {TreeRow} parent
   * @param {TreeRow[]} children
   * @returns {TreeRow[]} `children`.
   */
  const adopt = (parent, children) => {
    const parentId = reviewTree.treeItemId(parent) || built?.childIds.get(parent);
    for (const [index, child] of children.entries()) {
      built?.parents.set(child, parent);
      // Caller/message identities are scoped to their parent: the same caller can
      // occur under several changes. Position and sibling index distinguish repeats.
      if (parentId && !reviewTree.treeItemId(child)) {
        const key = JSON.stringify([child.type, child.file || child.relPath || '', child.pos ?? null, index]);
        built?.childIds.set(child, `${parentId}/child:${key}`);
      }
    }
    return children;
  };

  /**
   * @param {ProviderState|null} state
   * @param {number} analysisId
   */
  function rootRows(state, analysisId) {
    const round = roundRoot();
    const group = feedbackRoot();
    feedbackShown = group !== null;
    roundShown = round !== null;
    const rows = resultRows(state, analysisId);
    return [...(round ? [round] : []), ...(group ? [group] : []), ...rows];
  }

  /**
   * The root rows of the review itself: a placeholder, or the notices and file rows.
   * @param {ProviderState|null} state
   * @param {number} analysisId
   */
  function resultRows(state, analysisId) {
    const placeholder = models.buildPlaceholderRows({ phase: getPhase(), busy: isBusy(), state, repo: getRepoStatus() });
    if (placeholder) return placeholder;
    // A missing state got the placeholder above.
    const st = /** @type {ProviderState} */ (state);
    const made = builtFor(st);
    scheduleDecorationFlush();
    publishDecorations(analysisId, made.decorations);
    const files = effectiveOrder() === 'cards' ? cardRows(made) : fileOrderRows(made);
    const notices = [...models.buildNoticeRows(st.result), ...agentRows()];
    if (filter !== 'all' && files.length === 0) return [...notices, reviewTree.buildEmptyFilterRow(filter, getThreads().status)];
    const calm = calmRows(st, made.rows, files);
    return calm ? [...notices, ...calm] : [...notices, ...files];
  }

  /**
   * The Files order's root rows: the file rows the filter kept (or their folders), the worst path open.
   * @param {ReturnType<typeof builtFor>} made
   * @returns {TreeRow[]}
   */
  function fileOrderRows(made) {
    carded = { parents: new WeakMap(), groups: [] };
    const kept = reviewTree.filterFileRows(made.rows, filter, isReviewed, openThreadsOf, attentionSet()).map((e) => e.file);
    shownRoots = kept;
    // These rows are provider-owned. Keep the canonical objects so getParent,
    // actions and subsequent reads all refer to the same file, including the first.
    const files = layoutRows(kept);
    // Only the worst path starts open, so the first thing on screen is the thing to look at.
    markFirstPathOpen(files);
    return files;
  }

  /**
   * The By card order's root rows: a row per card that has a row the filter keeps, then the
   * "Other changes" container when it has one. The groups hold the canonical rows; the first
   * card starts open. Records which group each row sits under (`carded`) and leaves no
   * folding behind.
   * @param {ReturnType<typeof builtFor>} made
   * @returns {TreeRow[]}
   */
  function cardRows(made) {
    folded = { parents: new WeakMap() };
    const { shown, others, rest } = cardRootsOf(made);
    const parents = new WeakMap();
    shown.forEach((g, i) => { g.expanded = i === 0; for (const row of g.rows) parents.set(row, g); });
    if (others) {
      others.expanded = false;
      others.fileCount = new Set(rest.map((r) => r.relPath ?? r.finding?.relPath)).size;
      for (const child of rest) parents.set(child, others);
    }
    const roots = others && rest.length ? [...shown, others] : shown;
    carded = { parents, groups: roots };
    shownRoots = roots;
    return roots;
  }

  /**
   * What the filter leaves of the By card order: the cards with a row it keeps, and the
   * "Other changes" container with what it keeps (`rest`).
   * @param {ReturnType<typeof builtFor>} made
   * @returns {{ shown: TreeRow[], others: TreeRow|null, rest: TreeRow[] }}
   */
  function cardRootsOf(made) {
    const { groups, others } = groupsOf(made);
    return { shown: groups.filter((g) => visibleRows(g).length > 0), others, rest: others ? othersChildren(others) : [] };
  }

  /**
   * The root rows the view shows for the shown rows under the filter, in either order.
   * @param {ReturnType<typeof builtFor>} current
   * @returns {TreeRow[]}
   */
  function rootsOf(current) {
    if (effectiveOrder() !== 'cards') return reviewTree.filterFileRows(current.rows, filter, isReviewed, openThreadsOf, attentionSet()).map((e) => e.file);
    const { shown, others, rest } = cardRootsOf(current);
    return others && rest.length ? [...shown, others] : shown;
  }

  /**
   * The root row to repaint for a change in what a row says: in the By card order the card or
   * container it sits under; in the Files order its file, or the root folder above it.
   * @param {ReturnType<typeof builtFor>} current
   * @param {TreeRow} row A counting row.
   * @param {TreeRow[]} roots The root rows shown (`rootsOf`).
   * @returns {TreeRow|null} Null when the row's file or card is not shown.
   */
  function repaintRootOf(current, row, roots) {
    if (effectiveOrder() !== 'cards') {
      const file = current.parents.get(row) || row;
      return roots.includes(file) ? repaintTargetOf(file) : null;
    }
    const group = carded.parents.get(row) || carded.parents.get(current.parents.get(row) || row) || null;
    return group && roots.includes(group) ? group : null;
  }

  /**
   * What an "Other changes" container shows under the filter: the file rows it holds whole
   * and the loose rows of the files a card only partly holds, in the Files order's order.
   * @param {TreeRow} others
   * @returns {TreeRow[]}
   */
  function othersChildren(others) {
    const current = builtFor(/** @type {ProviderState} */ (shownState()));
    const { leftFiles, leftRows } = groupsOf(current);
    const loose = new Set(leftRows);
    const passing = new Set(reviewTree.filterFileRows([others], filter, isReviewed, openThreadsOf, attentionSet()).flatMap((e) => e.rows));
    const whole = new Set(leftFiles);
    return current.rows.flatMap((f) => (whole.has(f) ? (reviewTree.collectCountingRows([f]).some((r) => passing.has(r)) ? [f] : [])
      : (f.rows || []).filter((/** @type {TreeRow} */ r) => loose.has(r) && passing.has(r))));
  }

  /**
   * The rows the agent adds at the root of the review: a progress row while a hand-off waits
   * for the agent's result, and a notice (shown in the reviewed row's hover) when the stored
   * result is for another state of the branch.
   * @returns {TreeRow[]}
   */
  function agentRows() {
    const agent = getAgentReview();
    /** @type {TreeRow[]} */
    const rows = [];
    if (agent.waiting) {
      rows.push({ type: 'message', icon: 'loading~spin', contextValue: 'agentWaiting', label: `Waiting for your agent… (asked ${agent.waiting.askedAtText})`,
        tooltip: 'Impact Tree asked your agent to refine the cards. Check the prompt in your agent, send it, and let it finish. Its result appears here when it saves it with submit_cards. "Cancel waiting" only stops this row; it does not stop the agent.' });
    }
    if (agent.stale) {
      rows.push({ type: 'message', icon: 'warning', notice: 'agent', label: 'The agent\'s result is for another state of this branch',
        desc: 'ask again, or undo it',
        tooltip: 'The result does not match the cards of this analysis (the branch moved or the cards changed), so its cards and attention list are not used. Ask your agent again, or undo it.' });
    }
    return rows;
  }

  /**
   * The calm state of the review (gate G14): under the filter `all`, when no row needs
   * attention, a message row saying so and one collapsed container holding the root rows.
   * Records the container (`browsed`) either way.
   * @param {ProviderState} state
   * @param {TreeRow[]} allFiles Every file row of the result.
   * @param {TreeRow[]} rootFiles The root rows `layoutRows` made from them.
   * @returns {TreeRow[]|null} The message row and the container; null when the review is not calm.
   */
  function calmRows(state, allFiles, rootFiles) {
    browsed = { row: null, parents: new WeakMap() };
    if (filter !== 'all') return null;
    const calm = reviewTree.buildCalmRows(state.result, reviewTree.countReview(allFiles, isReviewed, attentionSet()));
    if (!calm) return null;
    const row = { ...calm.browse, children: rootFiles, files: allFiles };
    for (const child of rootFiles) browsed.parents.set(child, row);
    browsed.row = row;
    return [calm.calm, row];
  }

  /**
   * The root rows for the file rows the filter kept: the rows themselves in the flat
   * layout, or their folders in the tree layout. Records the folding (`folded`) either way.
   * @param {TreeRow[]} kept
   * @returns {TreeRow[]}
   */
  function layoutRows(kept) {
    if (getLayout() !== 'tree') {
      folded = { parents: new WeakMap() };
      return kept;
    }
    const made = foldFileRows(kept);
    const parents = new WeakMap();
    for (const folder of made.folders) for (const child of folder.children) parents.set(child, folder);
    folded = { parents };
    return made.rows;
  }

  /**
   * The row to repaint for a change in what a file row says: the file itself in the flat
   * layout, or the root folder it sits under in the tree layout, whose own description
   * (attention count, progress) changes with it.
   * @param {TreeRow} file
   * @returns {TreeRow}
   */
  const repaintTargetOf = (file) => {
    let row = file;
    for (let up = folded.parents.get(row); up; up = folded.parents.get(row)) row = up;
    return row;
  };

  /**
   * The rows of a file that the filter shows.
   * @param {TreeRow} file
   * @returns {TreeRow[]}
   */
  const visibleRows = (file) => reviewTree.filterFileRows([file], filter, isReviewed, openThreadsOf, attentionSet()).flatMap((e) => e.rows);
  // The children of an open file: its visible rows and the gap after them, or nothing
  // when the filter hides every row.
  /** @param {TreeRow} file @returns {TreeRow[]} */
  const fileChildren = (file) => {
    const rows = visibleRows(file);
    return rows.length ? [...rows, reviewTree.buildSpacerRow(file)] : rows;
  };

  // The callers and tests row under a change, from the result: no query.
  /**
   * @param {TreeRow} node A change row.
   * @param {number} analysisId
   */
  function impactRows(node, analysisId) {
    const state = getState();
    if (!state || !state.result) return [];
    const built = reviewTree.buildImpactRows(node, { result: state.result, uriOf: uriFor, rel: state.rel ? (f) => state.rel(f) : null });
    scheduleDecorationFlush();
    publishDecorations(analysisId, built.decorations);
    return built.rows;
  }

  // Asks the resolver for a row's callers. A query that failed or did not finish must
  // not look like a symbol nobody calls, so the answer says why it is incomplete.
  /** @param {TreeRow} node */
  async function queryCallers(node) {
    try {
      if (resolver.incomingWithStatus) {
        const answer = await resolver.incomingWithStatus(node.file, node.pos, true);
        return { callers: answer.callers, incomplete: answer.complete ? null : answer.reason || 'the caller query did not complete' };
      }
      const callers = await resolver.incoming(node.file, node.pos, true);
      return { callers, incomplete: 'this resolver does not report whether its caller search finished' };
    } catch (e) {
      // A rejection can be any value; one without a message gets the default text.
      const failure = /** @type {{ message?: string }|null|undefined} */ (e);
      return { callers: [], incomplete: (failure && failure.message) || 'the caller query failed' };
    }
  }

  // A caller row's own callers, queried when it is expanded. Callers are not reviewed,
  // so they carry no review parent.
  /**
   * @param {TreeRow} node A caller row.
   * @param {number} analysisId
   */
  async function callerRows(node, analysisId) {
    const state = getState();
    const answer = await queryCallers(node);
    // A newer analysis replaced the result while the query ran, so these callers belong
    // to a result no longer shown. The language server cannot cancel the query; it has
    // finished by now, and only its answer is dropped.
    if (!isCurrentAnalysis(analysisId)) return [];
    // The analysis already left untracked files out of the result's callers; the
    // resolver answering here does not, so they are dropped from its answer.
    const callers = models.dropExcludedCallers(answer.callers, state?.result?.excludedCallerPaths, state?.rel ? (f) => state.rel(f) : null);
    scheduleDecorationFlush();
    // Classifying call sites reads line positions from disk, so it happens here.
    const classified = callers.map((c) => ({
      caller: c,
      callSiteUpdates: state && state.classifyCallSiteUpdates
        ? state.classifyCallSiteUpdates(c.file, c.callSites) : models.NO_SITE_EVIDENCE,
    }));
    const ancestry = models.collectAncestry(node);
    const built = models.buildCallerRows(classified, {
      ancestry, reviewParent: null, changedKeys: (state && state.changedKeys) || new Set(),
      rel: state ? (f) => state.rel(f) : null, result: state && state.result, uriOf: uriFor,
    });
    publishDecorations(analysisId, built.decorations);
    const grouped = groupCallerRowsByFile(built.rows, { reviewParent: null, ancestry, uriOf: uriFor });
    if (answer.incomplete) grouped.push(models.buildIncompleteCallersRow(answer.incomplete, grouped.length > 0));
    return grouped;
  }

  /**
   * Full presentation invalidation, reserved for analysis, phase, filter and layout changes.
   * @param {'analysis'|'filter'|'layout'|'order'} [reason]
   */
  function refresh(reason = 'analysis') {
    if (disposed) return;
    _emitter.fire();
    presentation.fire({ reason });
  }

  /**
   * Applies one checkbox gesture against canonical rows of the shown result. Work and
   * temporary maps are bounded by its materialized counting rows. Old analysis rows
   * and no-op marks publish nothing. The batch persists at most once per boolean value.
   * @param {Array<{ row: TreeRow, on: boolean }>} changes
   */
  function setCheckedBatch(changes) {
    const state = shownState();
    if (disposed || !state || !review) return;
    const current = builtFor(state);
    const rootsBefore = rootsOf(current);
    const canonical = new Set(current.rows.flatMap((file) => [file, ...(file.rows || [])]));
    /** @type {Map<TreeRow, boolean>} */
    const requested = new Map();
    for (const { row, on } of changes) {
      if (!canonical.has(row)) continue;
      for (const target of reviewTree.collectTickTargets(row)) requested.set(target, on);
    }
    const changed = [...requested].filter(([row, on]) => idOf(row) && isReviewed(row) !== on);
    if (!changed.length) return;
    for (const on of [true, false]) {
      const ids = changed.filter((entry) => entry[1] === on).map(([row]) => idOf(row)).filter(Boolean);
      if (ids.length) review.setAll(ids, on);
    }
    const files = new Set(changed.map(([row]) => current.parents.get(row) || row));
    const ids = [...new Set([...changed.map(([row]) => row), ...files].map(reviewTree.treeItemId).filter(Boolean))];
    /** @type {ReviewProgress} */
    const event = Object.freeze({ analysisId: current.analysisId, changedIds: Object.freeze(/** @type {string[]} */ (ids)),
      filePaths: Object.freeze([...new Set(changed.filter(([row]) => row.type === 'finding').map(([row]) => row.finding.relPath))]) });
    progress.fire(event);
    if (disposed || !isCurrentAnalysis(current.analysisId) || getState()?.result !== current.result) return;
    const rootsAfter = rootsOf(current);
    if (rootsBefore.length !== rootsAfter.length || rootsBefore.some((row, i) => row !== rootsAfter[i])) {
      _emitter.fire(); // A file or card appeared/disappeared, including the empty-filter hint.
      return;
    }
    const targets = new Set(changed.map(([row]) => repaintRootOf(current, row, rootsAfter)));
    for (const root of targets) if (root) _emitter.fire(root);
  }

  /**
   * Repaints what a change of the review threads affects, never through `refresh()`: the
   * file rows of the named paths (each repaints its rows), or every shown file row when
   * the change names none or what is known changed (loaded, failed, dropped). Only when the
   * `threads` filter now shows other files is the root repainted, as a tick does. A review
   * that stops having threads turns the `threads` filter off.
   * @param {readonly string[]|null} paths Repository-relative paths whose threads changed;
   *   null when all may have.
   * @returns {void}
   */
  function threadsChanged(paths) {
    if (disposed) return;
    const status = getThreads().status;
    const all = paths === null || status !== paintedThreads;
    paintedThreads = status;
    if (status === 'none' && filter === 'threads') {
      filter = 'all';
      refresh('filter');
      threadEvents.fire({ paths });
      return;
    }
    const state = shownState();
    if (state) {
      const current = builtFor(state);
      const roots = rootsOf(current);
      if (shownRoots && (roots.length !== shownRoots.length || roots.some((row, i) => row !== /** @type {TreeRow[]} */ (shownRoots)[i]))) {
        _emitter.fire(); // the `threads` filter shows other files
      } else {
        const named = new Set(paths || []);
        for (const root of roots) if (all || (root.rows || []).some((/** @type {TreeRow} */ r) => named.has(r.relPath ?? r.finding?.relPath)) || named.has(root.relPath)) _emitter.fire(root);
      }
    }
    threadEvents.fire({ paths });
  }

  /**
   * Repaints the named files, and only those, when the filter shows them. For a change in
   * what a file row says that is not a tick (its viewed note).
   * @param {Iterable<string>} relPaths
   */
  function refreshFiles(relPaths) {
    const state = shownState();
    if (disposed || !state) return;
    const wanted = new Set(relPaths);
    const current = builtFor(state);
    if (effectiveOrder() === 'cards') {
      // Only the files "Other changes" holds whole are drawn as files.
      const { others, rest } = cardRootsOf(current);
      if (others && rest.some((r) => r.type !== 'finding' && wanted.has(r.relPath))) _emitter.fire(others);
      return;
    }
    const shown = reviewTree.filterFileRows(current.rows, filter, isReviewed, openThreadsOf, attentionSet()).map((e) => e.file);
    for (const file of shown) if (wanted.has(file.relPath)) _emitter.fire(file);
  }

  /**
   * Repaints what a change of the feedback drafts affects: the group alone, or the root when
   * the group appears or goes. Never the review's own rows.
   * @returns {void}
   */
  function feedbackChanged() {
    if (disposed) return;
    const has = getFeedbackDrafts().length > 0;
    const hasRound = getFeedbackRound() !== null;
    if (has !== feedbackShown || hasRound !== roundShown) { _emitter.fire(); return; }
    if (has) _emitter.fire(feedbackGroupRow);
    if (hasRound) _emitter.fire(roundGroupRow);
  }

  return {
    refreshFiles,
    feedbackChanged,
    /**
     * The "Feedback to send" group row, or null when there are no drafts.
     * @returns {TreeRow|null}
     */
    feedbackGroup: () => (getFeedbackDrafts().length ? feedbackGroupRow : null),
    /**
     * The file rows of the shown review: a `reviewFile` per file with a call graph, a
     * `file` row per file without. Canonical rows (as `setCheckedBatch` accepts them).
     * @returns {TreeRow[]} Empty when no review is shown.
     */
    fileRows() {
      const state = shownState();
      return state ? builtFor(state).rows : [];
    },
    onDidChangeTreeData: _emitter.event,
    onDidChangePresentation: presentation.event,
    /** Fires after `agentChanged` repainted the rows. */
    onDidChangeAgent: agentEvents.event,
    /** What the user's agent said changed: repaints every row, then tells the lenses. */
    agentChanged() {
      if (disposed) return;
      _emitter.fire();
      // The attention set changed with it: the counts, badge and menus follow.
      presentation.fire({ reason: 'agent' });
      agentEvents.fire(undefined);
    },
    /** The agent's note on a change, by change id, or null. @param {string} id */
    agentNoteOf: (id) => { const notes = getAgentNotes(); return notes ? notes.change(id) : null; },
    onDidChangeReview: progress.event,
    /** Fires `{ paths }` after `threadsChanged` repainted the rows. */
    onDidChangeThreads: threadEvents.event,
    refresh,
    threadsChanged,
    /** @returns {import('./review-threads').ThreadsView} */
    threadsView: () => getThreads(),
    threadsOfRow,
    dispose() {
      disposed = true;
      // wall-clock: next-turn — clears the pending flush on disposal
      if (decorationTimer !== null) clearTimeout(decorationTimer);
      decorationTimer = null;
      built = null;
      threadIndex = null;
      shownRoots = null;
      browsed = { row: null, parents: new WeakMap() };
      carded = { parents: new WeakMap(), groups: [] };
      groupsCache = null;
      _emitter.dispose(); presentation.dispose(); progress.dispose(); threadEvents.dispose(); agentEvents.dispose();
    },
    /** @param {TreeRow} n */
    getTreeItem(n) {
      if (n.type === 'feedbackRound' || n.type === 'feedbackRoundItem') {
        if (n === roundGroupRow) roundRoot();
        const item = renderRoundItem(vscode, /** @type {any} */ (n));
        item.id = n.type === 'feedbackRound' ? 'feedback:round' : `feedback:round:${n.itemId}`;
        return item;
      }
      if (n.type === 'feedbackGroup' || n.type === 'feedbackDraft') {
        // A group repainted alone (`feedbackChanged`) takes its count from the drafts now.
        if (n === feedbackGroupRow) feedbackRoot();
        const item = renderFeedbackItem(vscode, /** @type {any} */ (n));
        item.id = n.type === 'feedbackGroup' ? 'feedback:group' : `feedback:${n.draftId}`;
        return item;
      }
      const item = renderTreeItem(vscode, n, viewOf());
      const id = reviewTree.treeItemId(n) || built?.childIds.get(n) || (n.type === 'browse' ? 'browse:all' : undefined);
      if (id) item.id = id;
      return item;
    },
    /**
     * The row a row sits under, for the rows this provider handed out; undefined for a file
     * row, and for a row of an analysis that is no longer shown.
     * @param {TreeRow} n
     * @returns {TreeRow|undefined}
     */
    getParent: (n) => feedbackParents.get(n) || folded.parents.get(n) || browsed.parents.get(n) || carded.parents.get(n) || built?.parents.get(n),
    /** @param {TreeRow} [node] */
    async getChildren(node) {
      const analysisId = getAnalysisId();
      if (disposed) return [];
      if (!node) return rootRows(getState(), analysisId);
      switch (node.type) {
        case 'folder': case 'browse': return node.children;
        case 'card': return visibleRows(node);
        case 'others': return othersChildren(node);
        case 'reviewFile': return adopt(node, fileChildren(node));
        case 'finding': return adopt(node, impactRows(node, analysisId));
        case 'caller': return node.cycle ? [] : adopt(node, await callerRows(node, analysisId));
        case 'callerFile': return adopt(node, node.callers);
        case 'feedbackGroup': return feedbackChildren();
        case 'feedbackRound': return roundChildren();
        // a file without a call graph, a deleted symbol, outside lines and messages
        default: return [];
      }
    },
    /** @param {TreeRow} row @param {boolean} on */
    setChecked(row, on) { setCheckedBatch([{ row, on }]); },
    setCheckedBatch,
    clearReviewed() {
      if (disposed) return;
      const state = shownState();
      if (state) setCheckedBatch(reviewTree.collectCountingRows(builtFor(state).rows).map((row) => ({ row, on: false })));
      // Also discard stored identities for content no longer in the displayed result.
      review?.clear();
    },
    /**
     * The view's message and badge for what the tree shows: none while a placeholder row
     * is shown or there is no result, else `buildReviewSummary` with the current ticks.
     * @returns {{ message: string|undefined, badge: { value: number, tooltip: string }|undefined }}
     */
    summarize() {
      const state = summaryState();
      if (!state) return { message: undefined, badge: undefined };
      const counts = reviewTree.countReview(builtFor(state).rows, isReviewed, attentionSet());
      return reviewTree.buildReviewSummary(state.result, state.source, counts, filter, threadsModel.threadsMessageSuffix(getThreads()));
    },
    /**
     * How far the shown review has got.
     * @returns {import('./review-tree-model').ReviewCounts|null} Null when no review is shown.
     */
    reviewCounts() {
      const state = shownState();
      return state ? reviewTree.countReview(builtFor(state).rows, isReviewed, attentionSet()) : null;
    },
    /**
     * The unreviewed rows that need attention, in display order, whatever the filter.
     * @returns {TreeRow[]|null} Null when no review is shown, so "none left" is never
     *   confused with "not known".
     */
    attentionLeft() {
      const state = shownState();
      return state ? reviewTree.listAttentionLeft(builtFor(state).rows, isReviewed, attentionSet()) : null;
    },
    /**
     * What the Details progress strip shows: the review's source line and its counts
     * (`countReview`; the strip reads `attentionTotal` and `attention`).
     * @returns {({ line: string } & import('./review-tree-model').ReviewCounts)|null} Null
     *   when no review is shown or it has no counting rows.
     */
    reviewProgress() {
      const state = shownState();
      if (!state) return null;
      const counts = reviewTree.countReview(builtFor(state).rows, isReviewed, attentionSet());
      return counts.total ? { line: reviewTree.describeReviewSource(state.result, state.source), ...counts } : null;
    },
    /**
     * The analysis that owns actions drawn for the shown review. Stable across ticks and
     * filters; null while no result is shown. A later analysis invalidates old actions.
     * @returns {number|null}
     */
    reviewVersion: () => (shownState() ? getAnalysisId() : null),
    /** @returns {boolean} Whether the shown review is a PR preview (`result.tierA`). */
    isPreview() {
      const state = shownState();
      return Boolean(state && state.result.tierA);
    },
    /**
     * Review S7: short markers for languages whose whole answer set is in doubt, for the
     * host row (`incompleteLanguageMarkers`). Empty while no result is shown.
     * @returns {string[]}
     */
    languageMarkers() {
      const state = shownState();
      return state ? reviewTree.incompleteLanguageMarkers(state.result) : [];
    },
    /** @returns {import('./review-tree-model').ReviewFilter} */
    getFilter: () => filter,
    /** @returns {boolean} Whether the shown review has cards the By card order can draw. */
    hasCards,
    /** @returns {'files'|'cards'} The order the next root read uses. */
    getOrder: effectiveOrder,
    /** @returns {string|null} The first line of the agent's summary, for the reviewed row's hover; null when none is shown. */
    agentSummaryLine() {
      const summary = getAgentReview().summary;
      return summary ? summary.split('\n')[0] : null;
    },
    /** @returns {'flat'|'tree'} The layout the next root read uses. */
    getLayout: () => (getLayout() === 'tree' ? 'tree' : 'flat'),
    /**
     * Turns a filter on, turning the others off, or returns to all when it was on, and
     * repaints the view.
     * @param {'attention'|'unreviewed'|'threads'} name
     * @returns {void}
     */
    toggleFilter(name) {
      filter = reviewTree.toggleFilter(filter, name);
      refresh('filter');
    },
    /**
     * The first unreviewed row after `after` in the order the view shows, under the active
     * filter; see `findNextUnreviewed`.
     * @param {TreeRow|null} after A counting row or a file row, or null to start at the top.
     * @returns {TreeRow|null} Null when no review is shown or nothing is left.
     */
    nextUnreviewed(after) {
      const state = shownState();
      return state ? reviewTree.findNextUnreviewed(walkRows(builtFor(state)), { after, isReviewed, filter, openThreadsOf, agentAttention: attentionSet() }) : null;
    },
    /**
     * The first unreviewed row before `before` in the order the view shows, under the active
     * filter; see `findPreviousUnreviewed`.
     * @param {TreeRow|null} before A counting row or a file row, or null to start at the bottom.
     * @returns {TreeRow|null} Null when no review is shown or nothing is left.
     */
    previousUnreviewed(before) {
      const state = shownState();
      return state ? reviewTree.findPreviousUnreviewed(walkRows(builtFor(state)), { after: before, isReviewed, filter, openThreadsOf, agentAttention: attentionSet() }) : null;
    },
    /**
     * Whether a counting row is ticked.
     * @param {TreeRow} row
     * @returns {boolean}
     */
    isReviewed,
    /**
     * The file row or counting row of the shown review with this tree id (`treeItemId`),
     * whether or not the filter shows it.
     * @param {string} id
     * @returns {TreeRow|null} Null when no review is shown or no row has the id.
     */
    rowById(id) {
      const state = shownState();
      if (!state) return null;
      const rows = builtFor(state).rows.flatMap((f) => [f, ...(f.rows || [])]);
      return rows.find((r) => reviewTree.treeItemId(r) === id) || null;
    },
    /**
     * The row of the shown review for a line of a file's head side; see `findRowAtLine`.
     * @param {string} relPath Repo-relative path.
     * @param {number} line 1-based head-side line.
     * @returns {TreeRow|null} Null when no review is shown or the file is not in it.
     */
    rowAtLine(relPath, line) {
      const state = shownState();
      return state ? reviewTree.findRowAtLine(builtFor(state).rows, relPath, line) : null;
    },
    /**
     * The rows of a changed file in the shown review: its changes, deleted symbols and
     * outside-functions row, in the order the tree shows them.
     * @param {string} relPath Repo-relative path.
     * @returns {TreeRow[]} Empty when no review is shown, or the file is not in it or has no call graph.
     */
    changeRowsOf(relPath) {
      const state = shownState();
      const file = state && builtFor(state).rows.find((f) => f.relPath === relPath);
      return file && file.type === 'reviewFile' ? file.rows : [];
    },
    /**
     * The callers and tests row under a change row, as the tree shows them when it is expanded.
     * @param {TreeRow} row A change row.
     * @returns {TreeRow[]} Empty when no review is shown.
     */
    impactRowsOf: (row) => (shownState() ? impactRows(row, getAnalysisId()) : []),
  };
}
module.exports = { createTreeProvider, LEGEND: models.LEGEND };
