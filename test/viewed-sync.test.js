'use strict';
// Viewed sync when the review moves to another pull request; the fake store's writes settle when
// the test says so. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');
const { rootFiles } = require('./root-files');
const baseVscode = require('./vscode-stub');
const { createTreeProvider } = require('../src/views/changes/tree-provider');
const { createReviewState } = require('../src/session/review-state');
const { createViewedSync } = require('../src/diff-editor/viewed-sync');

// The shared stub's emitter delivers nothing; these tests need real events.
class Emitter {
  constructor() { this.listeners = new Set(); this.event = (l) => { this.listeners.add(l); return { dispose: () => this.listeners.delete(l) }; }; }
  fire(e) { for (const l of [...this.listeners]) l(e); }
  dispose() { this.listeners.clear(); }
}
const vscode = { ...baseVscode, EventEmitter: Emitter };

const BODY = { id: 'body', label: 'body' };
const change = (relPath, label, startLine) => ({
  file: `/r/${relPath}`, relPath, label, namePos: startLine * 10, startLine, endLine: startLine + 3, component: '(root)',
  kinds: [BODY], throwsAdded: [], stale: [], staleCallers: 0, callerState: 'none', callers: [], score: 1,
  testState: 'covered', tests: ['spec'],
});
const resultOf = (extra = {}) => ({
  allChanged: [], findings: [], deleted: [], outside: [], otherFiles: [], warnings: [], unanalysable: [], untested: [], testUnknown: [],
  testReachComputed: true, reachDepth: 2, mode: 'branch', requestedMode: 'branch', base: { ref: 'origin/main', sha: '0123456789' },
  changedFileCount: 1, fileStatus: {}, ...extra,
});
const TARGET = Object.freeze({ owner: 'o', name: 'r', number: 7, headOid: 'a'.repeat(40) });

// The store as the adapter sees it: state, change events, and setViewed whose promise the
// test settles. `github` is what the pretend GitHub holds; a finished write updates it and
// announces the reload the real store performs before it resolves.
function fakeStore({ target = TARGET, github = {} } = {}) {
  const emitter = new Emitter();
  let viewed = new Map(Object.entries(github));
  let state = target ? { kind: 'ready', target, model: { viewed } } : { kind: 'none' };
  const calls = [];
  const store = {
    getState: () => state,
    onDidChange: (l) => emitter.event(l),
    setViewed: (request) => new Promise((resolve) => { calls.push({ ...request, resolve }); }),
  };
  return {
    store, calls, emitter,
    /** GitHub's state changed (a load): announce it. */
    load(next, paths = null) {
      viewed = new Map(Object.entries(next));
      state = { kind: 'ready', target: state.target || TARGET, model: { viewed } };
      emitter.fire({ paths });
    },
    /** A write succeeded on GitHub: reload shows it, then the store's promise resolves. */
    succeed(call) {
      viewed = new Map(viewed);
      viewed.set(call.path, call.viewed ? 'VIEWED' : 'UNVIEWED');
      state = { kind: 'ready', target: state.target, model: { viewed } };
      emitter.fire({ paths: [call.path] });
      call.resolve({ ok: true });
    },
    failReload() { state = { kind: 'failed', target: state.target, previous: { viewed }, error: new Error('reload failed') }; emitter.fire({ paths: [] }); },
    fail(call, message = 'boom') { call.resolve({ ok: false, error: new Error(message) }); },
    retarget(target) { state = target ? { kind: 'loading', target, previous: null } : { kind: 'none' }; emitter.fire({ paths: null }); },
    githubOf: (path) => viewed.get(path),
  };
}
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

// A provider over `result` with a real review state, a viewed-sync adapter and a log of what
// the tree was told to repaint (undefined = the whole tree).
function setup(result, { github = {}, target = TARGET, maxQueuedWrites } = {}) {
  const backing = new Map();
  const review = createReviewState({ get: (k) => backing.get(k), update: (k, v) => backing.set(k, v) });
  review.configure('pr', null);
  let sync = null;
  const provider = createTreeProvider(vscode, {
    getState: () => ({ result, rowDetail: 'hover', rel: (f) => f.replace('/r/', ''), absPath: (p) => `/r/${p}` }),
    resolver: { incomingWithStatus: async () => ({ callers: [], complete: true }) }, review,
    viewedOf: (relPath, all) => (sync ? sync.statusOf(relPath, all) : null),
  });
  const fake = fakeStore({ github, target });
  const repaints = [];
  provider.onDidChangeTreeData((row) => repaints.push(row ? row.relPath : undefined));
  let presentations = 0;
  provider.onDidChangePresentation(() => presentations++);
  const make = () => { sync = createViewedSync({ provider, store: fake.store, maxQueuedWrites }); return sync; };
  const views = {
    provider, fake, repaints, review, make, sync: () => sync,
    get presentations() { return presentations; },
    files: async () => (await rootFiles(provider)).filter((r) => r.type === 'reviewFile' || r.type === 'file'),
    file: async (relPath) => (await views.files()).find((f) => f.relPath === relPath),
    rows: async (relPath) => provider.changeRowsOf(relPath),
    item: (row) => provider.getTreeItem(row),
    description: async (relPath) => views.item(await views.file(relPath)).description,
  };
  return views;
}

const twoFiles = () => resultOf({
  allChanged: [change('src/a.ts', 'one', 1), change('src/a.ts', 'two', 10), change('src/b.ts', 'solo', 1)],
  fileStatus: { 'src/a.ts': 'modified', 'src/b.ts': 'modified' },
});

test('results for a pull request no longer under review are ignored', async () => {
  const v = setup(twoFiles());
  v.make();
  const file = await v.file('src/a.ts');
  v.provider.setChecked(file, true);
  const [old] = v.fake.calls;
  v.fake.retarget({ ...TARGET, number: 8 });
  v.repaints.length = 0;
  v.fake.fail(old);
  await flush();
  assert.equal(v.fake.calls.length, 1, 'no follow-up, no retry state for the old review');
  assert.doesNotMatch(await v.description('src/a.ts'), /Viewed on GitHub not synced|👁/);
  assert.deepEqual(v.repaints.filter((r) => r), []);
  // and the new review starts clean
  v.fake.load({});
  v.provider.setChecked(await v.file('src/b.ts'), true);
  assert.equal(v.fake.calls.length, 2);
});

test('a success for the old pull request does not tick or write for the new one', async () => {
  const v = setup(twoFiles());
  v.make();
  v.provider.setChecked(await v.file('src/a.ts'), true);
  const [old] = v.fake.calls;
  v.fake.retarget({ ...TARGET, number: 8 });
  old.resolve({ ok: true });
  await flush();
  assert.equal(v.fake.calls.length, 1);
});

test('tick events of an analysis that is no longer current write nothing', async () => {
  const v = setup(twoFiles());
  let current = true;
  const sync = createViewedSync({ provider: v.provider, store: v.fake.store, isCurrentAnalysis: () => current });
  assert.ok(sync);
  current = false;
  v.provider.setChecked(await v.file('src/a.ts'), true);
  assert.equal(v.fake.calls.length, 0);
});
