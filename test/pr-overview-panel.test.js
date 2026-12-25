'use strict';
// The Pull Request tab's adapter, where golden scenarios do not reach: forged or outdated page
// messages, and moving to another pull request. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPullRequestPanel, parseMessage, MAX_DRAFTS } = require('../src/views/pr-tab/pr-overview-panel');
const { fakeWebviewPanel, deferred } = require('./extension-env');
const vscodeStub = require('./vscode-stub');

const TARGET = Object.freeze({ owner: 'o', name: 'r', number: 7, headOid: 'a'.repeat(40) });
const comment = (id, over = {}) => ({ id: `C_${id}`, databaseId: id, author: { login: 'bob', avatarUrl: null }, body: `body ${id}`,
  createdAt: '2026-01-02T03:04:05Z', pending: false, mine: false, canEdit: false, url: `https://x/${id}`, commitOid: null, originalCommitOid: null, originalLine: null, originalStartLine: null, ...over });
const thread = (id, over = {}, comments = [comment(id)]) => ({ id: `T_${id}`, path: 'src/a.js', side: 'RIGHT', line: 10, originalLine: 10,
  startLine: null, isResolved: false, isOutdated: false, fileLevel: false, canResolve: true, canUnresolve: false, canReply: true, comments, ...over });
const CLEAN_OVERVIEW = Object.freeze({
  kind: 'ready',
  merge: { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, isDraft: false, isMergeQueueEnabled: false,
    isInMergeQueue: false, methods: { merge: true, squash: true, rebase: true }, viewerPermission: 'WRITE', headMoved: false },
  labels: { items: [], more: 0 }, assignees: { items: [], more: 0 }, milestone: null, reviewers: { items: [], more: 0 }, checks: { kind: 'none' },
});
function reviewModel({ number = 7, threads = [], pending = null, own = false, title = 'Make it better', overview = CLEAN_OVERVIEW } = {}) {
  return {
    pr: { id: `PR_${number}`, number, title, body: 'b', url: 'https://x', state: 'OPEN', author: { login: 'alice', avatarUrl: null },
      viewerDidAuthor: own, headRefOid: 'a'.repeat(40), baseRefOid: 'c'.repeat(40), headRefName: 'feature', baseRefName: 'main' },
    threads, pendingReview: pending, viewed: new Map(), timeline: [], overview, incomplete: [],
  };
}
const ready = (model = reviewModel(), target = TARGET) => ({ kind: 'ready', target, model });

// Lets queued promise reactions run; no wall clock.
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeStore(initial) {
  let state = initial;
  const listeners = new Set();
  const calls = { submit: [], discard: 0, refresh: 0, merge: [] };
  // Each mutation answers with the next queued answer (a value or a promise), else ok.
  const answers = { submit: [], discard: [], merge: [] };
  return {
    calls, answers,
    getState: () => state,
    onDidChange(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    set(next) { state = next; for (const l of [...listeners]) l({ paths: null }); },
    listeners: () => listeners.size,
    submitReview(input) { calls.submit.push(input); return Promise.resolve(answers.submit.shift() ?? { ok: true }); },
    discardPendingReview() { calls.discard++; return Promise.resolve(answers.discard.shift() ?? { ok: true }); },
    mergePullRequest(input) { calls.merge.push(input); return Promise.resolve(answers.merge.shift() ?? { ok: true, value: 'f'.repeat(40) }); },
    async refresh() { calls.refresh++; },
  };
}

function fakeProvider() {
  const listeners = [];
  const provider = {
    attention: [], counts: { total: 3, left: 0, attention: 0, attentionTotal: 1 },
    attentionLeft: () => provider.attention, reviewCounts: () => provider.counts,
    onDidChangeReview(l) { listeners.push(l); return { dispose() {} }; },
    onDidChangePresentation(l) { listeners.push(l); return { dispose() {} }; },
    fire() { for (const l of listeners) l({}); },
  };
  return provider;
}

function setup(initial = ready(), { modalAnswer = 'Cancel review' } = {}) {
  const seen = { external: [], infos: [], errors: [], warnings: [], modals: [], contexts: {}, executed: [], panels: [], bars: [], opened: [], revealedRows: [], log: [] };
  const commands = new Map();
  const vscode = {
    ...vscodeStub,
    ViewColumn: { Active: -1 },
    Uri: { ...vscodeStub.Uri, parse: (raw) => ({ raw }) },
    env: { openExternal: async (uri) => { seen.external.push(uri.raw); return true; } },
    window: {
      createWebviewPanel: (...args) => { const p = fakeWebviewPanel(...args); seen.panels.push(p); return p; },
      createStatusBarItem: (alignment, priority) => {
        const item = { alignment, priority, text: '', visible: false, disposed: false,
          show() { this.visible = true; }, hide() { this.visible = false; }, dispose() { this.disposed = true; this.visible = false; } };
        seen.bars.push(item);
        return item;
      },
      showInformationMessage: (m) => { seen.infos.push(m); },
      showErrorMessage: (m) => { seen.errors.push(m); },
      showWarningMessage: async (m, options, ...items) => {
        if (options && options.modal) { seen.modals.push({ m, options, items }); return modalAnswer; }
        seen.warnings.push(m);
        return undefined;
      },
    },
    commands: {
      registerCommand: (name, fn) => { commands.set(name, fn); return { dispose: () => commands.delete(name) }; },
      executeCommand: async (name, ...args) => {
        if (name === 'setContext') { seen.contexts[args[0]] = args[1]; return undefined; }
        seen.executed.push([name, ...args]);
        return commands.has(name) ? commands.get(name)(...args) : undefined;
      },
    },
  };
  const store = fakeStore(initial);
  const provider = fakeProvider();
  const rows = { result: true };
  const created = createPullRequestPanel(vscode, {
    store, provider, log: (m) => seen.log.push(m),
    revealRow: async (id) => { seen.revealedRows.push(id); return rows.result; },
    revealThread: async (id) => { seen.opened.push(id); return id !== 'T_gone'; },
  });
  const panel = () => seen.panels.at(-1);
  const page = () => panel().page;
  return {
    seen, store, provider, commands, rows, created, panel, page,
    run: (name, ...args) => commands.get(name)(...args),
    open: () => commands.get('impactTree.showPullRequest')(),
    // A message as the current page's script sends it, carrying its own token. Like the
    // page, it does not wait for the extension to finish handling it.
    send(message) { panel().send({ ...message, token: tokenOf(panel()) }); return settle(); },
    dispose() { for (const d of created.disposables) d.dispose(); },
  };
}
const tokenOf = (panel) => /<script nonce="([^"]+)"/.exec(panel.webview.html)[1];
const textOf = (panel) => panel.webview.html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// ---- opening ------------------------------------------------------------------------

test('opens one tab per pull request with a locked-down webview, and reveals it when asked again', async () => {
  const env = setup();
  env.open();
  assert.equal(env.seen.panels.length, 1);
  const panel = env.panel();
  assert.equal(panel.viewType, 'impactTree.pullRequest');
  assert.equal(panel.title, 'Pull Request #7');
  assert.deepEqual(panel.webview.options, { enableScripts: true, localResourceRoots: [] });
  assert.equal(panel.options.retainContextWhenHidden, false);
  assert.match(textOf(panel), /Make it better #7/);
  env.run('impactTree.submitReview');
  assert.equal(env.seen.panels.length, 1, 'the tree title command opens the same tab');
  assert.equal(panel.reveals, 1);
  env.dispose();
});

// ---- the message boundary -----------------------------------------------------------

test('parseMessage accepts only the documented shapes with the current token', () => {
  const t = 'tok';
  const ok = [
    [{ type: 'submit', event: 'APPROVE', body: '', approveAnyway: false }, { type: 'submit', event: 'APPROVE', body: '', approveAnyway: false }],
    [{ type: 'discard' }, { type: 'discard' }], [{ type: 'retry' }, { type: 'retry' }],
    ...['MERGE', 'SQUASH', 'REBASE'].map((method) => [{ type: 'merge', method }, { type: 'merge', method }]), [{ type: 'ready' }, { type: 'ready' }],
    [{ type: 'revealThread', threadId: 'T_1' }, { type: 'revealThread', threadId: 'T_1' }],
    [{ type: 'revealRow', rowId: 'finding:a:b:1' }, { type: 'revealRow', rowId: 'finding:a:b:1' }],
    [{ type: 'draft', body: 'x' }, { type: 'draft', body: 'x' }],
    [{ type: 'openLink', url: 'https://github.com/o/r/runs/1' }, { type: 'openLink', url: 'https://github.com/o/r/runs/1' }],
  ];
  for (const [message, parsed] of ok) assert.deepEqual(parseMessage({ ...message, token: t, extra: 1 }, t), parsed);
  const bad = [
    null, 'submit', [], { type: 'discard' }, { type: 'discard', token: 'other' },
    { type: 'submit', event: 'MERGE', body: '', approveAnyway: false, token: t },
    { type: 'submit', event: 'COMMENT', body: 3, approveAnyway: false, token: t },
    { type: 'submit', event: 'COMMENT', body: 'x', token: t },
    { type: 'submit', event: 'COMMENT', body: 'x', approveAnyway: 'yes', token: t },
    { type: 'submit', event: 'COMMENT', body: 'x'.repeat(262145), approveAnyway: false, token: t },
    { type: 'revealThread', threadId: '', token: t }, { type: 'revealThread', threadId: 5, token: t },
    { type: 'revealRow', token: t }, { type: 'draft', token: t }, { type: 'merge', token: t },
    { type: 'merge', method: 'merge', token: t }, { type: 'merge', method: 'FAST_FORWARD', token: t }, { type: 'merge', method: 3, token: t },
    { type: 'merge', method: 'SQUASH' },
    { type: 'openLink', token: t }, { type: 'openLink', url: 5, token: t }, { type: 'openLink', url: '', token: t },
    { type: 'openLink', url: 'http://github.com/x', token: t }, { type: 'openLink', url: 'file:///etc/passwd', token: t },
    { type: 'openLink', url: 'javascript:alert(1)', token: t }, { type: 'openLink', url: `https://x/${'a'.repeat(3000)}`, token: t },
  ];
  for (const message of bad) assert.equal(parseMessage(message, t), null, JSON.stringify(message)?.slice(0, 80));
  assert.equal(parseMessage({ type: 'ready', token: null }, null), null, 'no page, no messages');
});

test('messages with no token, a wrong one, or an older page\'s token do nothing', async () => {
  const env = setup(ready(reviewModel({ threads: [thread(1)] })));
  env.open();
  const oldToken = tokenOf(env.panel());
  env.store.set(ready(reviewModel({ title: 'Renamed' })));
  assert.notEqual(tokenOf(env.panel()), oldToken, 'a new render has a new token');
  for (const token of [undefined, 'forged', oldToken]) {
    await env.panel().send({ type: 'submit', event: 'COMMENT', body: 'x', approveAnyway: false, token });
    await env.panel().send({ type: 'revealThread', threadId: 'T_1', token });
    await env.panel().send({ type: 'retry', token });
    await env.panel().send({ type: 'discard', token });
    await env.panel().send({ type: 'merge', method: 'SQUASH', token });
  }
  await settle();
  assert.deepEqual(env.store.calls, { submit: [], discard: 0, refresh: 0, merge: [] });
  assert.deepEqual(env.seen.executed, []);
  assert.equal(env.seen.modals.length, 0);
  env.dispose();
});

test('drafts are kept per pull request, and only the most recent ones', async () => {
  const env = setup();
  env.open();
  await env.send({ type: 'draft', body: 'for seven' });
  for (let n = 100; n < 100 + MAX_DRAFTS; n++) {
    env.store.set(ready(reviewModel({ number: n }), { ...TARGET, number: n }));
    env.open();
    await env.send({ type: 'draft', body: `for ${n}` });
  }
  env.store.set(ready(reviewModel({ number: 100 }), { ...TARGET, number: 100 }));
  env.open();
  assert.equal(env.page().el('summary').value, 'for 100');
  env.store.set(ready());
  env.open();
  assert.equal(env.page().el('summary').value, '', 'the oldest draft was dropped past the limit');
  env.dispose();
});

// ---- merge --------------------------------------------------------------------------

const mergeable = (merge = {}, { state = 'OPEN' } = {}) => {
  const model = reviewModel({ overview: { ...CLEAN_OVERVIEW, merge: { ...CLEAN_OVERVIEW.merge, ...merge } } });
  model.pr.state = state;
  return ready(model);
};
const OID = 'f'.repeat(40);

test('merge: a method the page does not offer is refused even if the page posts it, without a modal', async () => {
  const env = setup(mergeable({ methods: { merge: true, squash: true, rebase: false } }), { modalAnswer: 'Rebase and merge' });
  env.open();
  await env.send({ type: 'merge', method: 'REBASE' });
  assert.equal(env.seen.modals.length, 0);
  assert.deepEqual(env.store.calls.merge, []);
  assert.ok(env.seen.log.some((m) => /ignored a merge/.test(m)));
  env.dispose();
});

test('merge: nothing is asked or sent unless the state is clean, whatever the page posts', async () => {
  const blockedStates = [{ mergeStateStatus: 'BLOCKED' }, { mergeStateStatus: 'DIRTY' }, { mergeable: 'UNKNOWN' }, { isDraft: true, mergeStateStatus: 'DRAFT' },
    { isMergeQueueEnabled: true }, { viewerPermission: 'READ' }, { headMoved: true }];
  for (const merge of blockedStates) {
    const env = setup(mergeable(merge), { modalAnswer: 'Squash and merge' });
    env.open();
    await env.send({ type: 'merge', method: 'SQUASH' });
    assert.equal(env.seen.modals.length, 0, JSON.stringify(merge));
    assert.deepEqual(env.store.calls.merge, [], JSON.stringify(merge));
    env.dispose();
  }
  for (const state of ['MERGED', 'CLOSED']) {
    const env = setup(mergeable({}, { state }), { modalAnswer: 'Squash and merge' });
    env.open();
    await env.send({ type: 'merge', method: 'SQUASH' });
    assert.deepEqual(env.store.calls.merge, [], state);
    env.dispose();
  }
});

test('merge: a merge that finishes after its tab closed publishes nothing to a page, and the next tab has no result', async () => {
  const env = setup(mergeable(), { modalAnswer: 'Squash and merge' });
  env.open();
  const answer = deferred();
  env.store.answers.merge.push(answer.promise);
  await env.send({ type: 'merge', method: 'SQUASH' });
  const first = env.panel();
  env.store.set(ready(reviewModel({ number: 8 }), { ...TARGET, number: 8 }));
  assert.ok(first.disposed);
  answer.resolve({ ok: true, value: OID });
  await settle();
  assert.deepEqual(env.seen.log.filter((m) => /disposed/.test(m)), []);
  assert.deepEqual(env.seen.infos, ['Impact Tree: PR #7 was merged into main'], 'the merge happened, so the user is told');
  env.store.set(mergeable());
  env.open();
  assert.ok(!/Merged into main as/.test(textOf(env.panel())));
  env.dispose();
});

// ---- closing with the review --------------------------------------------------------

test('the tab closes when the pull request review ends or moves to another pull request, not on a new head', () => {
  const env = setup();
  env.open();
  env.store.set({ kind: 'loading', target: { ...TARGET, headOid: 'b'.repeat(40) }, previous: reviewModel() });
  assert.ok(!env.panel().disposed, 'same pull request, new head: still open');
  env.store.set({ kind: 'none' });
  assert.ok(env.panel().disposed);
  assert.equal(env.panel().listeners(), 0, 'its message subscription is gone');
  env.store.set(ready());
  env.open();
  env.store.set(ready(reviewModel({ number: 8 }), { ...TARGET, number: 8 }));
  assert.ok(env.panel().disposed);
  assert.equal(env.seen.panels.length, 2);
  env.dispose();
});

const RUN_URL = 'https://github.com/o/r/runs/1';
const withChecks = (checks) => ready(reviewModel({ overview: { ...CLEAN_OVERVIEW, checks } }));
const oneCheck = () => withChecks({ kind: 'ready', total: 1, incomplete: null,
  items: [{ name: 'lint', context: 'CI', state: 'passed', required: false, detail: null, url: RUN_URL }] });

test('openLink opens a loaded check\'s https link, from the Details link, and nothing else', async () => {
  const env = setup(oneCheck());
  env.open();
  env.page().click(env.page().all('[data-act="openLink"]')[0]);
  await settle();
  assert.deepEqual(env.seen.external, [RUN_URL]);
  // A link the page makes up is not a check's: ignored and logged.
  await env.send({ type: 'openLink', url: 'https://evil.example/phish' });
  assert.deepEqual(env.seen.external, [RUN_URL]);
  assert.match(env.seen.log.at(-1), /ignored a link/);
  // Not https, or not a string: refused at the message boundary.
  for (const url of ['http://github.com/o/r/runs/1', 'file:///etc/passwd', 5, undefined]) await env.send({ type: 'openLink', url });
  assert.deepEqual(env.seen.external, [RUN_URL]);
  // The token check applies as to every message.
  env.panel().send({ type: 'openLink', url: RUN_URL, token: 'stale' });
  await settle();
  assert.deepEqual(env.seen.external, [RUN_URL]);
  env.dispose();
});

test('openLink is ignored when the loaded checks are not ready, or no longer include that link', async () => {
  const env = setup(oneCheck());
  env.open();
  env.store.set(withChecks({ kind: 'none' }));
  await env.send({ type: 'openLink', url: RUN_URL });
  env.store.set(ready(reviewModel({ overview: { kind: 'failed', error: new Error('x') } })));
  await env.send({ type: 'openLink', url: RUN_URL });
  assert.deepEqual(env.seen.external, []);
  env.dispose();
});

test('openWhenLoaded: a pick that stopped waiting opens nothing later', () => {
  const env = setup({ kind: 'none' });
  const stop = env.created.openWhenLoaded(7);
  stop();
  env.store.set(ready());
  assert.equal(env.seen.panels.length, 0);
  // Stopping an older pick does not cancel a newer one.
  const older = env.created.openWhenLoaded(8);
  env.created.openWhenLoaded(9);
  older();
  env.store.set(ready(reviewModel(), { ...TARGET, number: 9 }));
  assert.equal(env.panel().title, 'Pull Request #9');
});
