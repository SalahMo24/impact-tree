'use strict';
// The review tree's repaints, summary, legend and the gap after an open file group, through the
// provider and the vscode stub. What its rows say is golden/review-tree.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rootFiles } = require('./root-files');
const vscode = require('./vscode-stub');
const { createTreeProvider } = require('../src/views/changes/tree-provider');
const { createReviewState } = require('../src/session/review-state');
const { createDecorationProvider } = require('../src/diff-editor/decorations');
const model = require('../src/views/changes/review-tree-model');

const BODY = { id: 'body', label: 'body' };
const SIG = { id: 'sig', label: 'signature', short: 'sig' };
const NO_SITES = { updated: [], untouched: [], unknown: [] };

const callerOf = (relPath, label, pos) => {
  const sites = [{ start: pos + 1, end: pos + 4 }];
  return { file: `/r/${relPath}`, pos, label, test: false, callSites: sites, sites: 1, callSiteUpdates: { ...NO_SITES, untouched: sites } };
};
const change = (relPath, label, startLine, extra = {}) => ({
  file: `/r/${relPath}`, relPath, label, namePos: startLine * 10, startLine, endLine: startLine + 3, component: '(root)',
  kinds: [BODY], throwsAdded: [], stale: [], staleCallers: 0, callerState: 'none', callers: [], score: 1,
  testState: 'covered', tests: ['spec'], ...extra,
});
// a signature change whose one caller was not updated: level 0, needs attention
const stale = (relPath, label, startLine, extra = {}) => {
  const c = callerOf('src/user.ts', 'user', startLine * 7);
  return change(relPath, label, startLine, { kinds: [SIG], callerState: 'resolved', callers: [c], staleCallers: 1, stale: [{ label: c.label }], ...extra });
};
const resultOf = (extra = {}) => ({
  allChanged: [], findings: [], deleted: [], outside: [], otherFiles: [], warnings: [], unanalysable: [], untested: [], testUnknown: [],
  testReachComputed: true, reachDepth: 2, mode: 'branch', requestedMode: 'branch', base: { ref: 'origin/main', sha: '0123456789' },
  changedFileCount: 1, fileStatus: {}, ...extra,
});

function viewOf(result, { state = {}, review = null } = {}) {
  const decorated = [];
  const provider = createTreeProvider(vscode, {
    getState: () => ({ result, rowDetail: 'hover', rel: (f) => f.replace('/r/', ''), absPath: (p) => `/r/${p}`, ...state }),
    resolver: { incomingWithStatus: async () => ({ callers: [], complete: true }) }, review,
    decorate: { register: (uri, d) => decorated.push({ uri: uri.toString(), ...d }), flush() {} },
  });
  const files = async () => (await rootFiles(provider)).filter((r) => r.type === 'reviewFile' || r.type === 'file');
  const fileAt = async (relPath) => (await files()).find((f) => f.relPath === relPath);
  return { provider, decorated, files, fileAt, item: (row) => provider.getTreeItem(row) };
}
const memoryReview = () => {
  const store = new Map();
  return createReviewState({ get: (k) => store.get(k), update: (k, v) => store.set(k, v) });
};

// ---- 2. the status letter on every row, the colour on file rows only --------------------
test('a change differing only in colour is a new decoration value, and an unchanged one publishes nothing', () => {
  const { EventEmitter } = require('node:events');
  const bus = new EventEmitter();
  const decorate = createDecorationProvider({ ...vscode, EventEmitter: class {
    constructor() { this.event = (listener) => { bus.on('fire', listener); return { dispose() {} }; }; }
    fire(uris) { bus.emit('fire', uris); }
    dispose() {}
  } });
  const fired = [];
  decorate.onDidChangeFileDecorations((uris) => fired.push(uris));
  const uri = vscode.Uri.file('/r/a.ts').with({ fragment: '1' });
  decorate.register(uri, { status: 'added', tooltip: 't', tint: false });
  decorate.flush();
  decorate.register(uri, { status: 'added', tooltip: 't', tint: false });
  decorate.flush();
  assert.equal(fired.length, 1);
  decorate.register(uri, { status: 'added', tooltip: 't' });
  decorate.flush();
  assert.equal(fired.length, 2, 'turning the colour on is a change');
});

// ---- 6. the one-line summary -------------------------------------------------------------
test('the summary reads PR or mode, the attention count, how many were looked at and the filter', () => {
  const counts = { total: 5, left: 3, attention: 2, attentionTotal: 4 };
  const result = resultOf({ base: { ref: 'origin/main', sha: 'abc' } });
  assert.equal(model.buildReviewSummary(result, { kind: 'pr', pr: { number: 15 } }, counts).message, 'PR #15 · 2 need attention · 2 of 4 looked at');
  assert.equal(model.buildReviewSummary(result, { kind: 'local' }, counts).message, 'Branch + uncommitted · 2 need attention · 2 of 4 looked at');
  assert.equal(model.buildReviewSummary(result, { kind: 'pr', pr: { number: 15 } }, counts, 'attention').message,
    'PR #15 · 2 need attention · 2 of 4 looked at · filter: needs attention');
  assert.equal(model.buildReviewSummary(result, null, counts, 'unreviewed').message, 'Branch + uncommitted · 2 need attention · 2 of 4 looked at · filter: unreviewed');
  assert.doesNotMatch(model.buildReviewSummary(result, null, counts).message, /origin\/main/, 'the base is not named');
});

// ---- 7. the gap after an open file group ---------------------------------------------------
const sampleResult = () => resultOf({
  allChanged: [stale('src/a.ts', 'bad', 10), change('src/a.ts', 'quiet', 30), change('src/b.ts', 'other', 5)],
  fileStatus: { 'src/a.ts': 'modified', 'src/b.ts': 'modified' },
});

test('an expanded file ends with one inert spacer row', async () => {
  const { provider, fileAt, item } = viewOf(sampleResult(), { review: memoryReview() });
  const a = await fileAt('src/a.ts');
  const children = await provider.getChildren(a);
  assert.deepEqual(children.map((r) => r.type), ['finding', 'finding', 'spacer']);
  const spacer = children.at(-1);
  const rendered = item(spacer);
  assert.equal(rendered.label, '');
  assert.equal(rendered.iconPath, undefined);
  assert.equal(rendered.checkboxState, undefined);
  assert.equal(rendered.command, undefined);
  assert.equal(rendered.tooltip, undefined);
  assert.equal(rendered.contextValue, 'spacer');
  assert.equal(rendered.collapsibleState, vscode.TreeItemCollapsibleState.None);
  assert.equal(rendered.id, 'spacer:src/a.ts');
  assert.equal(provider.getParent(spacer), a);
  assert.deepEqual(await provider.getChildren(spacer), []);
  const bSpacer = (await provider.getChildren(await fileAt('src/b.ts'))).at(-1);
  assert.notEqual(item(bSpacer).id, rendered.id, 'each file has its own');
});

test('the spacer id is stable across reads and ticks, and a ticked file keeps its one spacer', async () => {
  const { provider, fileAt, item } = viewOf(sampleResult(), { review: memoryReview() });
  const a = await fileAt('src/a.ts');
  const before = item((await provider.getChildren(a)).at(-1)).id;
  provider.setChecked(a, true);
  const after = await provider.getChildren(a);
  assert.equal(after.filter((r) => r.type === 'spacer').length, 1);
  assert.equal(item(after.at(-1)).id, before);
});

test('a filter that hides all of a file gives it no spacer; a file with visible rows keeps one', async () => {
  const { provider, fileAt } = viewOf(sampleResult(), { review: memoryReview() });
  provider.toggleFilter('unreviewed');
  const a = await fileAt('src/a.ts');
  const b = await fileAt('src/b.ts');
  provider.setChecked((await provider.getChildren(b))[0], true);
  assert.deepEqual((await provider.getChildren(a)).map((r) => r.type), ['finding', 'finding', 'spacer']);
  assert.deepEqual(await provider.getChildren(b), [], 'every row of b is reviewed: no children, so no spacer');
  provider.toggleFilter('unreviewed');
  provider.toggleFilter('attention');
  assert.deepEqual((await provider.getChildren(a)).map((r) => r.type), ['finding', 'spacer'], 'only the row that needs attention, then the gap');
  assert.deepEqual(await provider.getChildren(b), [], 'b has nothing that needs attention');
});

test('the spacer is not a counting row, and counts, line lookup and next-unreviewed ignore it', async () => {
  const { provider, files, fileAt } = viewOf(sampleResult(), { review: memoryReview() });
  const rows = await files();
  const spacer = model.buildSpacerRow(rows[0]);
  assert.deepEqual(model.collectCountingRows(rows).filter((r) => r.type === 'spacer'), []);
  assert.deepEqual(model.collectTickTargets(spacer), [], 'it has no checkbox to stand for');
  assert.deepEqual(provider.reviewCounts(), { total: 3, left: 3, attention: 1, attentionTotal: 1 });
  assert.equal(provider.rowAtLine('src/a.ts', 31)?.type, 'finding');
  assert.equal(provider.rowAtLine('src/a.ts', 500)?.type, 'reviewFile', 'a line in no change is the file, never its spacer');
  assert.equal(provider.rowById('spacer:src/a.ts'), null);
  await fileAt('src/a.ts');
  // walk the whole review: no row it lands on is a spacer
  const seen = [];
  for (let next = provider.nextUnreviewed(null); next && seen.length < 10; next = provider.nextUnreviewed(next)) {
    seen.push(next.type);
    provider.setChecked(next, true);
  }
  assert.deepEqual(seen, ['finding', 'finding', 'finding']);
  assert.equal(provider.nextUnreviewed(null), null, 'nothing is left');
});

// ---- 7. fewer states (P2): three colours in the tree, the exact state in words ------------

const STATE_GLYPHS = /[⛔✓●∅△○?−≡🧪↑]/u;
test('the legend explains the colours without glyph tokens, and the state names are frozen and distinct', () => {
  const { LEGEND, STATE_NAMES } = require('../src/views/changes/tree-row-models');
  const names = [...STATE_NAMES.levels, STATE_NAMES.deleted, STATE_NAMES.outside];
  const legendText = LEGEND.map(([, label, desc]) => `${label} ${desc}`).join('\n');
  assert.match(legendText, /Red icon — Callers not updated/);
  assert.match(legendText, /Amber icon/);
  assert.match(legendText, /No colour — Fine/);
  assert.doesNotMatch(legendText, STATE_GLYPHS);
  assert.ok(Object.isFrozen(STATE_NAMES) && Object.isFrozen(STATE_NAMES.levels));
  assert.equal(new Set(names).size, names.length, 'no two states share a name');
});
