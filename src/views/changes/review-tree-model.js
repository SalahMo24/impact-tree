// @ts-check
'use strict';
const path = require('path');
const { changedSymbolKeys } = require('../../engine/changed-symbols');
const models = require('./tree-row-models');
const { groupCallerRowsByFile } = require('./tree-grouping');

// The file-first review tree as data: one row per changed file, each holding the changes,
// deleted symbols and "top-level changes" lines of that file, worst first. Pure: nothing
// here reads session state, registers a decoration or touches the editor, and no input
// is modified. Rows come from the builders of tree-row-models, so a change, deleted,
// outside or plain file row has exactly the fields the review identity reads, and a tick
// stored under the old tree is the same tick here. A function whose rows need a
// decoration returns it as data, as those builders do.
//
// A file with a call graph is a `reviewFile` row. It has no review identity of its own:
// its checkbox is derived from its rows. A file without one is a `file` row, which is its
// own counting row. So is a file whose only change is its top-level lines: one counting
// row under one file row would say the same thing twice, so the `file` row carries the
// lines (`ranges`, `desc`) and is the counting row.

/** @typedef {import('./tree-row-models').TreeRow} TreeRow */
/** @typedef {import('./tree-row-models').DecorationRequest} DecorationRequest */
/** @typedef {import('./tree-row-models').ResourceUriOf} ResourceUriOf */

// Below every verdict level (0 to 4): a file with nothing to rank by sorts after all others.
const NO_GRAPH_LEVEL = 5;

/**
 * A label split at its last dot, so a nested method shows its own name and where it lives.
 * @param {string} label
 * @returns {{ name: string, container: string|null }}
 */
function splitLabel(label) {
  const dot = label.lastIndexOf('.');
  if (dot <= 0 || dot === label.length - 1) return { name: label, container: null };
  return { name: label.slice(dot + 1), container: label.slice(0, dot) };
}

/**
 * A row ready to be ordered inside its file: a copy with its display name, and the keys
 * the order reads.
 * @param {TreeRow} row A change, deleted or outside row.
 * @param {string} relPath The file the row belongs to.
 * @param {number} line `startLine` for a change or deleted symbol, the first range for outside lines.
 * @returns {{ row: TreeRow, relPath: string, level: number, isOutside: boolean, line: number }}
 */
const toEntry = (row, relPath, line) => ({
  row: row.type === 'outside' ? row : { ...row, ...splitLabel(row.label) },
  relPath, level: models.classifyRowVerdict(row).level, isOutside: row.type === 'outside', line,
});

/**
 * Orders the rows of one file: verdict level, then outside rows after the others of their
 * level, then line. Rows equal in all three keep their incoming order.
 * @param {{ level: number, isOutside: boolean, line: number }} a
 * @param {{ level: number, isOutside: boolean, line: number }} b
 * @returns {number} `Array.prototype.sort` result.
 */
const compareEntries = (a, b) => a.level - b.level || Number(a.isOutside) - Number(b.isOutside) || a.line - b.line;

/**
 * The rows with `showContainer` set on each change and deleted row when the file's such
 * rows sit in more than one container, the top level counting as one. Only then does a
 * container name tell rows apart.
 * @param {TreeRow[]} rows One file's rows.
 * @returns {TreeRow[]} Copies of the rows that carry a container; the others as given.
 */
function markMixedContainers(rows) {
  const named = (/** @type {TreeRow} */ r) => r.type === 'finding' || r.type === 'deleted';
  const mixed = new Set(rows.filter(named).map((r) => r.container ?? null)).size > 1;
  return rows.map((r) => (named(r) ? { ...r, showContainer: mixed } : r));
}

/**
 * The file row of a path that has rows.
 * @param {any} result
 * @param {string} relPath
 * @param {Array<{ row: TreeRow, level: number }>} entries Sorted.
 * @param {ResourceUriOf} uriOf
 * @returns {{ file: TreeRow, decoration: DecorationRequest }}
 */
function buildReviewFileRow(result, relPath, entries, uriOf) {
  const rows = markMixedContainers(entries.map((e) => e.row));
  const file = rows[0].file;
  const uri = uriOf(file, null);
  const status = models.getFileStatus(result, relPath);
  return {
    file: {
      type: 'reviewFile', label: path.basename(relPath), relPath, file, status,
      level: Math.min(...entries.map((e) => e.level)), attention: entries.filter((e) => e.level <= 1).length,
      rows, decorationUri: uri,
    },
    decoration: { uri, status, tooltip: relPath },
  };
}

/**
 * The `file` row of a path whose only change row is one top-level ("outside") row. It is
 * that row's counting row: it keeps its `file`, `ranges` and `desc`, and the review
 * identity reads it as the top-level row (a tick stored under the row stays a tick), but
 * it has no child row. Its verdict level is the top-level row's (4).
 * @param {any} result
 * @param {string} relPath
 * @param {{ row: TreeRow, level: number }} entry The path's one top-level entry.
 * @param {ResourceUriOf} uriOf
 * @returns {{ file: TreeRow, decoration: DecorationRequest }}
 */
function buildTopLevelFileRow(result, relPath, entry, uriOf) {
  const { row } = entry;
  const uri = uriOf(row.file, null);
  const status = models.getFileStatus(result, relPath);
  return {
    file: {
      type: 'file', label: path.basename(relPath), relPath, status: String(status), absPath: row.file, file: row.file,
      ranges: row.ranges, desc: row.desc, level: entry.level, attention: 0, decorationUri: uri,
    },
    decoration: { uri, status, tooltip: relPath },
  };
}

/**
 * The paths the result reports as changed: those git lists and the files without a call
 * graph, without repeats.
 * @param {any} result
 * @returns {string[]}
 */
const collectChangedPaths = (result) => [...new Set([
  ...Object.keys(result.fileStatus || {}), ...(result.otherFiles || []).map((/** @type {any} */ f) => f.path),
])];

/**
 * Files first by worst level, then by how many rows need attention, then by how many rows
 * there are, each more first, then by path.
 * @param {TreeRow} a
 * @param {TreeRow} b
 * @returns {number}
 */
const compareFiles = (a, b) => a.level - b.level || (b.attention || 0) - (a.attention || 0)
  || (b.rows || []).length - (a.rows || []).length || a.relPath.localeCompare(b.relPath);

/**
 * The entries of every change, deleted and outside row of a result, built through the
 * existing row builders.
 * @param {any} result
 * @param {ResourceUriOf} uriOf
 * @returns {{ entries: ReturnType<typeof toEntry>[], decorations: DecorationRequest[] }}
 */
function buildEntries(result, uriOf) {
  const changed = result.allChanged || [];
  const gone = result.deleted || [];
  const lines = result.outside || [];
  const changes = models.buildChangeRows(changed, { result, uriOf });
  const deletions = models.buildDeletedRows(gone, { result, uriOf });
  const outsides = models.buildOutsideRows(lines, { result, uriOf });
  // each builder returns one row per input, in order
  return {
    entries: [
      ...changes.rows.map((row, i) => toEntry(row, changed[i].relPath, changed[i].startLine)),
      ...deletions.rows.map((row, i) => toEntry(row, gone[i].relPath, gone[i].startLine ?? 0)),
      ...outsides.rows.map((row, i) => toEntry(row, lines[i].relPath, lines[i].ranges[0]?.[0] ?? 0)),
    ],
    decorations: [...changes.decorations, ...deletions.decorations, ...outsides.decorations],
  };
}

/**
 * The review tree's top level: one row per changed path, worst first. A path with rows
 * becomes a `reviewFile` row holding them; a path without, or listed in `otherFiles`
 * with none, becomes a `file` row of level 5.
 * @param {any} result An `analyze()` or `analyzeRemote()` result; not modified.
 * @param {{ uriOf: ResourceUriOf, absPath?: ((relPath: string) => string)|null }} opts
 *   `absPath` makes a path absolute; without it a `file` row has no resource and no decoration.
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildFileRows(result, { uriOf, absPath = null }) {
  const built = buildEntries(result, uriOf);
  /** @type {Map<string, typeof built.entries>} */
  const byPath = new Map();
  for (const e of built.entries) byPath.set(e.relPath, [...(byPath.get(e.relPath) || []), e]);
  /** @type {DecorationRequest[]} */
  const decorations = [...built.decorations];
  /** @type {TreeRow[]} */
  const files = [];
  for (const [relPath, entries] of byPath) {
    const sorted = entries.slice().sort(compareEntries);
    const alone = sorted.length === 1 && sorted[0].isOutside;
    const made = alone ? buildTopLevelFileRow(result, relPath, sorted[0], uriOf) : buildReviewFileRow(result, relPath, sorted, uriOf);
    files.push(made.file);
    decorations.push(made.decoration);
    // A file that is only its top-level lines has no row for them, so no decoration for one.
    if (alone) {
      const dropped = sorted[0].row.decorationUri;
      for (let i = decorations.length - 1; i >= 0; i--) if (decorations[i].uri === dropped) decorations.splice(i, 1);
    }
  }
  const others = new Map((result.otherFiles || []).map((/** @type {any} */ f) => [f.path, f]));
  const leaves = collectChangedPaths(result).filter((p) => !byPath.has(p))
    .map((p) => ({
      path: p, status: String(others.get(p)?.status ?? models.getFileStatus(result, p)),
      ...(others.get(p)?.notAnalysed ? { notAnalysed: others.get(p).notAnalysed } : {}),
    }));
  const leafRows = models.buildFileLeafRows(leaves, { absPath, uriOf });
  // A file that was not analysed is amber (level 1) and counts toward attention, so it sorts
  // with the other "check by hand" files and never sits among the quiet ones.
  files.push(...leafRows.rows.map((r) => (r.notAnalysed ? { ...r, level: 1, attention: 1 } : { ...r, level: NO_GRAPH_LEVEL })));
  decorations.push(...leafRows.decorations);
  return { rows: files.sort(compareFiles), decorations };
}

/**
 * The rows under a change row: its direct callers, the row closing an unfinished caller
 * search, and one tests row once the tests were searched. The callers are the ones the result holds, which already
 * carry their call state, so these rows agree with the verdict's "N of M callers".
 * @param {TreeRow} changeRow A row from `buildFileRows`.
 * @param {{ result: any, uriOf: ResourceUriOf, rel?: ((file: string) => string)|null }} opts
 *   `rel` maps a caller's file to its repo-relative path; without it the file is its own path.
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildImpactRows(changeRow, { result, uriOf, rel = null }) {
  const change = changeRow.finding;
  const classified = (change.callers || []).map((/** @type {any} */ c) => ({
    caller: c, callSiteUpdates: c.callSiteUpdates ?? models.NO_SITE_EVIDENCE,
  }));
  const ancestry = models.collectAncestry(changeRow);
  const built = models.buildCallerRows(classified, {
    ancestry, reviewParent: null, changedKeys: changedSymbolKeys(result.allChanged || []), rel, result, uriOf,
  });
  const rows = groupCallerRowsByFile(built.rows, { reviewParent: null, ancestry, uriOf });
  if (change.callersComplete === false) {
    rows.push(models.buildIncompleteCallersRow(change.callersIncompleteReason || 'the caller search did not finish', rows.length > 0));
  }
  const tests = buildTestsRow(change, result);
  if (tests) rows.push(tests);
  return { rows, decorations: built.decorations };
}

/**
 * The one row saying what is known about tests reaching a change, once they were searched.
 * A state the result does not define is not an answer, so it reads as unknown. A change
 * whose tests were not searched (a PR preview, or before test reach is computed) has no
 * row: what was not done is said in the change's hover (`describeTestReach`), and the
 * command to do it is on the review's row.
 * @param {any} change
 * @param {any} result
 * @returns {TreeRow|null} Null when the tests were not searched.
 */
function buildTestsRow(change, result) {
  if (!result.testReachComputed) return null;
  const state = change.testState;
  if (state === 'covered') {
    const tests = change.tests || [];
    return { type: 'message', icon: 'beaker', testState: state, label: tests.length ? `Tested by ${tests.join(', ')}` : 'Tested' };
  }
  if (state === 'uncovered') {
    const note = models.buildReachScopeNote(result);
    return { type: 'message', icon: 'beaker', testState: state, label: note[0].toUpperCase() + note.slice(1) };
  }
  return { type: 'message', icon: 'question', testState: 'unknown', label: 'Test reach unknown',
    desc: change.testReachIncompleteReason || 'the test search did not finish' };
}

/**
 * The rows a reviewer ticks: the change, deleted and outside rows of every `reviewFile`,
 * and every `file` row. Caller and tests rows never count. A `browse` row (the calm
 * state's container, which the provider adds around the file rows) stands for its files.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @returns {TreeRow[]}
 */
const collectCountingRows = (files) => files.flatMap((f) => (f.type === 'reviewFile' || f.type === GROUP_CARD || f.type === GROUP_OTHERS ? f.rows
  : f.type === 'browse' ? collectCountingRows(f.files) : [f]));

// The By card order's groups (card-order.js): a card, and the container of the rows no card
// holds. Each holds the counting rows it stands for in `rows`, so a walk and a count read
// them as they read a `reviewFile`.
const GROUP_CARD = 'card';
const GROUP_OTHERS = 'others';

// The row types that are counting rows: one checkbox each, ticked on their own.
const COUNTING_TYPES = new Set(['finding', 'deleted', 'outside', 'file']);

/**
 * The gap closing an expanded file group. It is a child row only so that it shows while
 * the file is open; it is not a counting row, has no review identity of its own, and
 * is not among the file's `rows`.
 * @param {TreeRow} file A `reviewFile` row.
 * @returns {TreeRow}
 */
const buildSpacerRow = (file) => ({ type: 'spacer', label: '', relPath: file.relPath });

/**
 * The counting rows a checkbox on `row` stands for. A `reviewFile`'s checkbox is derived
 * from its rows, so it stands for all of them; a counting row stands for itself; any
 * other row (a folder of the tree layout, a caller, a message, a tests row) has no checkbox
 * and stands for nothing.
 * @param {TreeRow} row
 * @returns {TreeRow[]}
 */
const collectTickTargets = (row) => (row.type === 'browse' ? collectCountingRows(row.files)
  : row.type === 'reviewFile' ? row.rows : COUNTING_TYPES.has(row.type) ? [row] : []);

/**
 * The ids of the changes the agent named in `attention`, the one set the views read beside
 * the engine's verdicts (gate G15). Empty with no agent result, or while the engine's
 * cards are shown. A change id is `relPath#namePos`.
 * @typedef {ReadonlySet<string>} AgentAttention
 */

/** @type {AgentAttention} */
const NO_AGENT_ATTENTION = new Set();

/**
 * The change id (`relPath#namePos`, the id the agent's result and the cards use) of a change
 * row, or of a deleted row that knows its position.
 * @param {TreeRow} row
 * @returns {string|null} Null for any other row.
 */
function changeIdOf(row) {
  if (row.finding) return `${row.finding.relPath}#${row.finding.namePos}`;
  return row.type === 'deleted' && row.namePos != null ? `${row.relPath}#${row.namePos}` : null;
}

/**
 * Whether a counting row needs attention (gate G15, the one definition): the engine gives it
 * a verdict at level 0 or 1, or the agent named its change in `attention`. A file without a
 * call graph has no verdict and does not, unless it was not analysed: nothing was
 * established about it, so it needs a look (amber, "check by hand").
 * @param {TreeRow} row A counting row.
 * @param {AgentAttention} [agentAttention] The change ids the agent named.
 * @returns {boolean}
 */
function needsAttention(row, agentAttention = NO_AGENT_ATTENTION) {
  if (row.type === 'file') return Boolean(row.notAnalysed);
  if (models.classifyRowVerdict(row).level <= 1) return true;
  const id = changeIdOf(row);
  return id !== null && (agentAttention.has(id) || (row.type === 'deleted' && agentAttention.has(`${id}!deleted`)));
}

/**
 * How far a review has got: `total` is every counting row and `left` the unreviewed ones;
 * `attentionTotal` the rows that need attention, reviewed or not; `attention` the
 * unreviewed ones among them. So `attentionTotal - attention` is how many have been
 * looked at.
 * @typedef {{ total: number, left: number, attention: number, attentionTotal: number }} ReviewCounts
 */

/**
 * The counts of a review. One definition of done (docs/UX_PLAN.md, gate G14): the review is
 * done when every row that needs attention has been looked at, so progress counts those
 * rows. Every other row can still be marked reviewed, but it is not counted against the
 * reviewer.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {(row: TreeRow) => boolean} isReviewed Whether a counting row is ticked.
 * @param {AgentAttention} [agentAttention] The change ids the agent named.
 * @returns {ReviewCounts}
 */
function countReview(files, isReviewed, agentAttention = NO_AGENT_ATTENTION) {
  const rows = collectCountingRows(files);
  const left = rows.filter((r) => !isReviewed(r));
  const flagged = rows.filter((r) => needsAttention(r, agentAttention));
  return { total: rows.length, left: left.length, attention: left.filter((r) => needsAttention(r, agentAttention)).length, attentionTotal: flagged.length };
}

/**
 * The progress of a review in words, for the view message, the Details strip, the status
 * bar and the approve check, so they cannot disagree.
 * @param {ReviewCounts} counts From `countReview`.
 * @returns {{ looked: number, attentionTotal: number, lookedAtText: string|null, calmText: string, summaryText: string }}
 *   `lookedAtText` is `3 of 5 looked at`, null when nothing needs attention; `calmText` is
 *   `107 changes` (`1 change`), what a review with nothing to look at says instead;
 *   `summaryText` is the two parts the view message and the status bar share:
 *   `2 need attention · 3 of 5 looked at`, or `107 changes · nothing needs attention`.
 */
function describeProgress({ total, attention, attentionTotal }) {
  const looked = attentionTotal - attention;
  const lookedAtText = attentionTotal > 0 ? `${looked} of ${attentionTotal} looked at` : null;
  const calmText = `${total} change${total === 1 ? '' : 's'}`;
  return {
    looked, attentionTotal, lookedAtText, calmText,
    summaryText: lookedAtText === null ? `${calmText} · nothing needs attention` : `${models.attentionCountText(attention)} · ${lookedAtText}`,
  };
}

/**
 * The unreviewed rows that need attention, in the order the tree shows them (the order
 * `buildFileRows` gives, whatever the filter). These are what the approve check lists.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {(row: TreeRow) => boolean} isReviewed Whether a counting row is ticked.
 * @param {AgentAttention} [agentAttention] The change ids the agent named.
 * @returns {TreeRow[]}
 */
const listAttentionLeft = (files, isReviewed, agentAttention = NO_AGENT_ATTENTION) => collectCountingRows(files)
  .filter((r) => !isReviewed(r) && needsAttention(r, agentAttention));

/**
 * The filters of the change view: everything, only the unreviewed rows that need
 * attention, only the unreviewed rows, or only the rows with unresolved review threads.
 * @typedef {'all'|'attention'|'unreviewed'|'threads'} ReviewFilter
 */

/**
 * How many unresolved posted threads a row has (`openCount` over its threads), or null
 * when that is not known (no review threads, or not loaded). The `threads` filter keeps
 * nothing whose count is not known.
 * @typedef {(row: TreeRow) => number|null} OpenThreadsOf
 */

/** @type {OpenThreadsOf} */
const NO_THREAD_COUNTS = () => null;

// What the view's message calls each filter that narrows the tree.
const FILTER_LABELS = { attention: 'needs attention', unreviewed: 'unreviewed', threads: 'unresolved threads' };

/**
 * The filter after the reviewer toggles `name`: that one on, or all when it was already on.
 * There is one value, so turning one filter on turns the others off.
 * @param {ReviewFilter} current
 * @param {'attention'|'unreviewed'|'threads'} name
 * @returns {ReviewFilter}
 */
const toggleFilter = (current, name) => (current === name ? 'all' : name);

/**
 * Whether a counting row passes a filter.
 * @param {TreeRow} row A counting row.
 * @param {ReviewFilter} filter
 * @param {(row: TreeRow) => boolean} isReviewed
 * @param {OpenThreadsOf} openThreadsOf
 * @param {AgentAttention} [agentAttention] The change ids the agent named.
 * @returns {boolean}
 */
function passesFilter(row, filter, isReviewed, openThreadsOf, agentAttention = NO_AGENT_ATTENTION) {
  if (filter === 'attention') return needsAttention(row, agentAttention) && !isReviewed(row);
  if (filter === 'unreviewed') return !isReviewed(row);
  if (filter === 'threads') return (openThreadsOf(row) ?? 0) > 0;
  return true;
}

/**
 * The files that pass a filter, each with the counting rows that do, in display order. A
 * file is kept when at least one of its counting rows passes; a file without a call graph
 * is its own counting row and never needs attention. Under `threads`, a file is also kept
 * when it has unresolved threads that sit on none of its rows (outdated, file-level or on
 * the base side), with only the rows that have some. Each `file` is the row given, not a
 * copy: its checkbox and counts stand for all its rows, not only the visible ones. Caller
 * and tests rows are not counting rows and are not filtered.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {ReviewFilter} filter
 * @param {(row: TreeRow) => boolean} isReviewed Whether a counting row is ticked.
 * @param {OpenThreadsOf} [openThreadsOf] Read only by the `threads` filter.
 * @param {AgentAttention} [agentAttention] The change ids the agent named; read by the `attention` filter.
 * @returns {Array<{ file: TreeRow, rows: TreeRow[] }>}
 */
function filterFileRows(files, filter, isReviewed, openThreadsOf = NO_THREAD_COUNTS, agentAttention = NO_AGENT_ATTENTION) {
  return files
    .map((file) => ({ file, rows: collectCountingRows([file]).filter((r) => passesFilter(r, filter, isReviewed, openThreadsOf, agentAttention)) }))
    .filter((e) => e.rows.length > 0 || (filter === 'threads' && (openThreadsOf(e.file) ?? 0) > 0));
}

/**
 * The one row shown in place of an empty tree when a filter leaves nothing, so a tree that
 * is empty because everything is reviewed does not look broken. Under `threads`, an empty
 * tree says whether that is because there are none, or because they are not known.
 * @param {'attention'|'unreviewed'|'threads'} filter
 * @param {'none'|'loading'|'failed'|'ready'} [threads] What is known of the review threads.
 * @returns {TreeRow}
 */
function buildEmptyFilterRow(filter, threads = 'ready') {
  if (filter === 'attention') {
    return { type: 'message', icon: 'pass', label: 'Nothing needs attention',
      tooltip: 'Every change that needs attention is reviewed. Turn the filter off to see the rest.' };
  }
  if (filter === 'unreviewed') {
    return { type: 'message', icon: 'pass', label: 'Everything is reviewed',
      tooltip: 'Every change is reviewed. Turn the filter off to see them.' };
  }
  if (threads === 'loading') return { type: 'message', icon: 'loading~spin', label: 'Loading the review threads…' };
  if (threads === 'failed') {
    return { type: 'message', icon: 'warning', label: 'The review threads could not be loaded',
      tooltip: 'This does not mean there are none. Refresh to try again, or turn the filter off.' };
  }
  if (threads === 'none') {
    return { type: 'message', icon: 'info', label: 'This review has no pull request threads',
      tooltip: 'Only a review of a GitHub pull request has review threads. Turn the filter off to see the changes.' };
  }
  return { type: 'message', icon: 'pass', label: 'No unresolved threads',
    tooltip: 'No file of this pull request has an unresolved thread. Turn the filter off to see the changes.' };
}

/**
 * The id a row has in the tree view, which keeps a row's expansion across a refresh and
 * lets the view reveal it. Only folder rows, file rows, counting rows, a file's spacer and
 * the By card order's groups have one: caller, caller-file and tests rows can repeat under several parents, and an id
 * is unique in a tree.
 * @param {TreeRow} row
 * @returns {string|undefined}
 */
function treeItemId(row) {
  if (row.type === 'folder') return `folder:${row.relPath}`;
  if (row.type === 'reviewFile') return `file:${row.relPath}`;
  if (row.type === 'spacer') return `spacer:${row.relPath}`;
  if (row.type === GROUP_CARD) return `card:${row.cardId}`;
  if (row.type === GROUP_OTHERS) return 'others:all';
  if (!COUNTING_TYPES.has(row.type)) return undefined;
  const relPath = row.relPath ?? row.finding?.relPath;
  // a deleted symbol has no position, so its key stands in
  return `${row.type}:${relPath}:${row.label}:${row.pos ?? row.key ?? ''}`;
}

/**
 * The first unreviewed counting row after `after` in display order, with the filter
 * applied. The walk wraps once to the top, so it may end at `after` itself when that is the
 * only row left. A row the filter hides still marks the place to start from.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {{ after?: TreeRow|null, isReviewed: (row: TreeRow) => boolean, filter: ReviewFilter, openThreadsOf?: OpenThreadsOf, agentAttention?: AgentAttention }} opts
 *   `after` is a counting row or a file row; a file row stands just before its own rows.
 *   Without it, or when it is not among `files`, the walk starts at the top.
 * @returns {TreeRow|null} Null when no row is left.
 */
function findNextUnreviewed(files, opts) {
  const { order, shown, here } = walkOf(files, opts);
  return [...order.slice(here + 1), ...order.slice(0, here + 1)].find((r) => shown.has(r)) || null;
}

/**
 * The first unreviewed counting row before `after` in display order, with the filter
 * applied: `findNextUnreviewed` walked backwards. It wraps once to the bottom, so it may
 * end at `after` itself when that is the only row left.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {{ after?: TreeRow|null, isReviewed: (row: TreeRow) => boolean, filter: ReviewFilter, openThreadsOf?: OpenThreadsOf, agentAttention?: AgentAttention }} opts
 *   As for `findNextUnreviewed`. A file row stands just before its own rows, so the walk
 *   from it starts at the row above the file. Without `after`, the walk starts at the bottom.
 * @returns {TreeRow|null} Null when no row is left.
 */
function findPreviousUnreviewed(files, opts) {
  const { order, shown, here } = walkOf(files, opts);
  // `here` is -1 without a start, which means "past the bottom" going backwards.
  const from = here < 0 ? order.length : here;
  return [...order.slice(0, from).reverse(), ...order.slice(from).reverse()].find((r) => shown.has(r)) || null;
}

/**
 * What both walks share: the rows in display order, the unreviewed ones the filter shows,
 * and the index of the row the walk starts from.
 * @param {TreeRow[]} files
 * @param {{ after?: TreeRow|null, isReviewed: (row: TreeRow) => boolean, filter: ReviewFilter, openThreadsOf?: OpenThreadsOf, agentAttention?: AgentAttention }} opts
 * @returns {{ order: TreeRow[], shown: Set<TreeRow>, here: number }} `here` is -1 without a usable start.
 */
function walkOf(files, { after = null, isReviewed, filter, openThreadsOf = NO_THREAD_COUNTS, agentAttention = NO_AGENT_ATTENTION }) {
  /** @type {TreeRow[]} */
  const order = files.flatMap((f) => (f.type === 'reviewFile' || f.type === GROUP_CARD || f.type === GROUP_OTHERS ? [f, ...f.rows] : [f]));
  const shown = new Set(filterFileRows(files, filter, isReviewed, openThreadsOf, agentAttention).flatMap((e) => e.rows).filter((r) => !isReviewed(r)));
  const here = after ? order.findIndex((r) => treeItemId(r) === treeItemId(after)) : -1;
  return { order, shown, here };
}

/**
 * What is reviewed: `PR #15`, or the mode's label (`Branch vs base`) for a local review (with the mode it was
 * asked for when the analysis fell back to another).
 * @param {any} result
 * @param {{ kind: string, pr?: { number: number } }|null|undefined} source The session's source.
 * @returns {string}
 */
function describeReviewSubject(result, source) {
  const pr = source && (source.kind === 'pr' || source.kind === 'checkout') && source.pr ? source.pr.number : null;
  const asked = result.requestedMode && result.requestedMode !== result.mode ? ` (requested ${models.MODE_LABELS[result.requestedMode] ?? result.requestedMode})` : '';
  return pr == null ? `${models.MODE_LABELS[result.mode] ?? result.mode}${asked}` : `PR #${pr}`;
}

/**
 * What a review is against, for the Details progress strip: `PR #15 against main`.
 * @param {any} result
 * @param {{ kind: string, pr?: { number: number } }|null|undefined} source The session's source.
 * @returns {string}
 */
const describeReviewSource = (result, source) => `${describeReviewSubject(result, source)} against ${result.base.ref}`;

/**
 * The view's message and badge for a shown result: what is reviewed, how many unreviewed
 * rows need attention, and how many of the rows that need attention have been looked at
 * (`PR #15 · 2 need attention · 3 of 5 looked at`). A review where nothing needs attention
 * says so (`PR #15 · 107 changes · nothing needs attention`) and has no badge. The base is
 * named by the Details progress strip. The review is named by `describeReviewSubject`.
 * @param {any} result
 * @param {{ kind: string, pr?: { number: number } }|null|undefined} source The session's source.
 * @param {ReviewCounts} counts From `countReview`.
 * @param {ReviewFilter} [filter] The active filter; the message names it when it narrows the tree.
 * @param {string} [threads] What the review threads add before the filter's name
 *   (`threadsMessageSuffix`); nothing by default.
 * @returns {{ message: string, badge: { value: number, tooltip: string }|undefined }} No
 *   badge once no row that needs attention is left.
 */
function buildReviewSummary(result, source, counts, filter = 'all', threads = '') {
  const what = describeReviewSubject(result, source);
  const named = filter === 'all' ? '' : ` · filter: ${FILTER_LABELS[filter]}`;
  const { attention, attentionTotal } = counts;
  return {
    message: `${what} · ${describeProgress(counts).summaryText}${threads}${named}`,
    badge: attention > 0 ? { value: attention, tooltip: `${attention} of ${attentionTotal} need attention still to look at` } : undefined,
  };
}

/**
 * Whether the analysis behind a result leaves out evidence, so that "nothing to flag" would
 * say more than it knows (CODING_STYLE section 1). Incomplete means any of: a PR preview
 * (`result.tierA`: only the PR's own files are searched); callers still resolving
 * (`result.callersPending`); a change whose caller search did not finish
 * (`allChanged[].callersComplete === false`, the flag behind the "More callers may be
 * missing" row); a file that was not analysed (`otherFiles[].notAnalysed`); a component
 * that could not be analysed (`result.unanalysable`); or an analysis warning
 * (`result.warnings`).
 * @param {any} result
 * @returns {boolean}
 */
const isAnalysisIncomplete = (result) => Boolean(result.tierA) || Boolean(result.callersPending)
  || (result.allChanged || []).some((/** @type {any} */ c) => c.callersComplete === false)
  || (result.otherFiles || []).some((/** @type {any} */ f) => f.notAnalysed)
  || (result.unanalysable || []).length > 0 || (result.warnings || []).length > 0;

/**
 * The calm state of the review tree: when no counting row needs attention, a message row
 * saying so, and a collapsed container for the file rows. It hedges when the analysis was
 * incomplete, and never says "Nothing to flag" bare when evidence is missing.
 * @param {any} result
 * @param {ReviewCounts} counts From `countReview`.
 * @returns {{ calm: TreeRow, browse: TreeRow }|null} Null when something needs attention
 *   or there is no file row; `browse` has no `children` yet, the provider sets them.
 */
function buildCalmRows(result, counts) {
  if (counts.attentionTotal > 0 || counts.total === 0) return null;
  const incomplete = isAnalysisIncomplete(result);
  /** @type {TreeRow} */
  const calm = !incomplete
    ? { type: 'message', icon: 'pass', label: 'Nothing to flag',
      desc: `every caller updated, or a body-only change${(result.allChanged || []).some((/** @type {any} */ c) => models.classifyChangeVerdict(c).testsLeft) ? '; some tests were not updated' : ''}` }
    : { type: 'message', icon: 'info', label: 'Nothing to flag in what was searched',
      desc: result.tierA ? 'check out and analyse for the full picture'
        : result.callersPending ? 'callers are still being resolved' : 'some callers or files could not be searched' };
  const browse = { type: 'browse', label: `Browse all ${describeProgress(counts).calmText}`, icon: 'list-flat', expanded: false };
  return { calm, browse };
}

/**
 * The row for a line of a file's head side: the innermost change containing it, else the
 * file's outside row when one of its ranges contains it, else the file row.
 * @param {TreeRow[]} files The rows from `buildFileRows`.
 * @param {string} relPath Repo-relative path.
 * @param {number} line 1-based head-side line.
 * @returns {TreeRow|null} Null when no changed file has that path.
 */
function findRowAtLine(files, relPath, line) {
  const file = files.find((f) => f.relPath === relPath);
  if (!file) return null;
  if (file.type !== 'reviewFile') return file;
  /** @type {TreeRow[]} */
  const rows = file.rows;
  const around = rows.filter((r) => r.finding && line >= r.finding.startLine && line <= r.finding.endLine);
  const innermost = around.reduce((/** @type {TreeRow|null} */ best, r) => (!best || span(r) < span(best) ? r : best), null);
  if (innermost) return innermost;
  const outside = rows.find((r) => r.type === 'outside' && r.ranges.some((/** @type {number[]} */ [lo, hi]) => line >= lo && line <= hi));
  return outside || file;
}

/** @param {TreeRow} row A change row. @returns {number} Its length in lines, less one. */
const span = (row) => row.finding.endLine - row.finding.startLine;

/**
 * Review S7: a short, visible marker per language whose every caller answer in the review is
 * in doubt, for the review host row's description (its notices are only in the hover):
 * - a language an answer put in doubt (`result.incompleteLanguages`, C#: its server missed
 *   callers or failed the load check): "C# callers incomplete";
 * - C# with no call hierarchy (NO_HIERARCHY_NOTE, the probe said no): "C# from syntax only".
 * @param {any} result
 * @returns {string[]}
 */
function incompleteLanguageMarkers(result) {
  if (!result) return [];
  /** @type {string[]} */
  const out = [];
  for (const l of result.incompleteLanguages || []) out.push(`${l.name} callers incomplete`);
  const { NO_HIERARCHY_NOTE } = require('../../languages/csharp/provider');
  if ((result.warnings || []).some((/** @type {unknown} */ w) => typeof w === 'string' && w.startsWith(NO_HIERARCHY_NOTE)) && !out.some((m) => m.startsWith('C# '))) out.push('C# from syntax only');
  return out;
}

module.exports = {
  incompleteLanguageMarkers,
  buildFileRows, buildImpactRows, collectCountingRows, collectTickTargets, needsAttention, changeIdOf, NO_AGENT_ATTENTION, GROUP_CARD, GROUP_OTHERS, countReview, describeProgress, isAnalysisIncomplete, buildCalmRows, listAttentionLeft, describeReviewSource, buildReviewSummary,
  findRowAtLine, filterFileRows, toggleFilter, findNextUnreviewed, findPreviousUnreviewed, treeItemId, buildEmptyFilterRow, buildSpacerRow,
};
