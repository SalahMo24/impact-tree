'use strict';
// The review store when the review moves to another pull request or head while GitHub is asked;
// the fake client answers when the test says so. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');

const { createPullRequestReviewStore, reviewDataOf, reviewTargetOf, ReviewStoreError } = require('../src/github/pr-review-store');

const HEAD = 'a'.repeat(40);
const TARGET = Object.freeze({ owner: 'o', name: 'r', number: 7, headOid: HEAD });
const OTHER = Object.freeze({ owner: 'o', name: 'r', number: 8, headOid: 'b'.repeat(40) });

// ---- GitHub-shaped fixtures (the store loads through the real L2 normaliser) ----------

const comment = (id, over = {}) => ({
  id: `C_${id}`, databaseId: id, author: { login: 'bob', avatarUrl: null }, body: `body ${id}`,
  createdAt: '2026-01-02T03:04:05Z', state: 'SUBMITTED', viewerDidAuthor: false, viewerCanUpdate: false, url: `https://x/${id}`, diffHunk: '', commit: null, originalCommit: null, originalLine: null, originalStartLine: null, ...over,
});
const thread = (id, over = {}, comments = [comment(id)]) => ({
  id: `T_${id}`, isResolved: false, isOutdated: false, path: 'src/a.js', line: 10, originalLine: 10,
  startLine: null, originalStartLine: null, diffSide: 'RIGHT', subjectType: 'LINE',
  viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
  comments: { totalCount: comments.length, pageInfo: { hasNextPage: false }, nodes: comments }, ...over,
});
const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });

/**
 * One load's answer.
 * @param {{ number?: number, threads?: object[], pending?: object|null, files?: object[], viewerDidAuthor?: boolean }} [o]
 */
function answer({ number = 7, threads = [thread(1)], pending = null, files = [{ path: 'src/a.js', viewerViewedState: 'UNVIEWED' }], viewerDidAuthor = false } = {}) {
  return { repository: { pullRequest: {
    id: `PR_${number}`, number, title: 't', body: 'b', url: 'https://x', state: 'OPEN', author: null,
    viewerDidAuthor, headRefOid: number === 8 ? OTHER.headOid : HEAD, baseRefOid: 'c'.repeat(40), headRefName: 'f', baseRefName: 'main',
    reviewThreads: page(threads),
    reviews: { nodes: pending ? [pending] : [] },
    files: page(files),
    timelineItems: { nodes: [] },
  } } };
}

// ---- a GitHub client whose calls stay open until the test settles them --------------

/** A good overview answer for the commit asked about. */
const overviewAnswer = (headOid) => ({ repository: {
  mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: true, viewerPermission: 'WRITE',
  pullRequest: {
    headRefOid: headOid, isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
    isMergeQueueEnabled: false, isInMergeQueue: false,
    labels: { totalCount: 0, nodes: [] }, assignees: { totalCount: 0, nodes: [] }, milestone: null, reviewRequests: { totalCount: 0, nodes: [] }, latestReviews: { totalCount: 0, nodes: [] },
  },
  object: { statusCheckRollup: null },
} });

function fakeGitHub() {
  const calls = [];
  const overviewCalls = [];
  const waiting = [];
  return {
    calls,
    overviewCalls,
    /** What the overview query answers; a test replaces it. */
    overview: (variables) => Promise.resolve(overviewAnswer(variables.headOid)),
    graphql(query, variables, options = {}) {
      // The overview follows every review load; it answers at once so each test's own
      // calls (`calls`) stay the review's and the mutations'.
      if (/^query ImpactTreePullRequestOverview\b/.test(query)) {
        overviewCalls.push({ variables, signal: options.signal });
        return this.overview(variables);
      }
      let settle;
      const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      const call = {
        name: /^(?:query|mutation) (\w+)/.exec(query)[1], variables, signal: options.signal,
        resolve: (value) => settle.resolve(value), reject: (error) => settle.reject(error),
      };
      calls.push(call);
      const next = waiting.shift();
      if (next) next(call);
      return promise;
    },
    /** The call number `i` (0-based), once it has been made. */
    call(i) {
      if (calls[i]) return Promise.resolve(calls[i]);
      return new Promise((resolve) => { waiting.push(() => resolve(calls[i])); });
    },
  };
}

// Lets the promise reactions already queued run. Not a timer: no wall-clock dependency.
const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup({ target = TARGET, analysisId = 1 } = {}) {
  const gh = fakeGitHub();
  let current = { target, analysisId };
  const logs = [];
  const store = createPullRequestReviewStore({
    gh, getTarget: () => current.target, getAnalysisId: () => current.analysisId, log: (m) => logs.push(m),
  });
  const changes = [];
  store.onDidChange((c) => changes.push(c));
  return {
    gh, store, changes, logs,
    /** A new analysis, optionally of a different target. */
    move(next = {}) { current = { ...current, ...next, analysisId: current.analysisId + 1 }; store.sync(); },
    /** A new analysis the store has not been told about yet. */
    bumpGenerationQuietly() { current = { ...current, analysisId: current.analysisId + 1 }; },
  };
}

/** A store showing the review loaded from `fixture`. */
async function ready(fixture = answer(), options) {
  const env = setup(options);
  env.store.sync();
  (await env.gh.call(0)).resolve(fixture);
  await settle();
  assert.equal(env.store.getState().kind, 'ready');
  env.changes.length = 0;
  return env;
}

test('a load superseded by a target change is aborted and its late answer discarded', async () => {
  const { gh, store, changes, move } = setup();
  store.sync();
  const stale = await gh.call(0);
  move({ target: OTHER });
  assert.equal(stale.signal.aborted, true);
  assert.deepEqual(store.getState(), { kind: 'loading', target: OTHER, previous: null });
  const fresh = await gh.call(1);
  assert.equal(fresh.variables.number, 8);
  changes.length = 0;

  stale.resolve(answer({ number: 7 }));           // a client that ignored its signal
  await settle();
  assert.equal(store.getState().kind, 'loading');
  assert.deepEqual(changes, []);

  fresh.resolve(answer({ number: 8 }));
  await settle();
  assert.equal(store.getState().kind, 'ready');
  assert.equal(reviewDataOf(store.getState()).pr.number, 8);
});

test('a load answered after the analysis moved on publishes nothing, and the next sync reloads', async () => {
  const { gh, store, changes, bumpGenerationQuietly } = setup();
  store.sync();
  const load = await gh.call(0);
  changes.length = 0;
  bumpGenerationQuietly();
  load.resolve(answer());
  await settle();
  assert.equal(store.getState().kind, 'loading');
  assert.deepEqual(changes, []);
  store.sync();
  (await gh.call(1)).resolve(answer());
  await settle();
  assert.equal(store.getState().kind, 'ready');
});

test('refresh during a load aborts it and only the newer answer is shown', async () => {
  const { gh, store } = setup();
  store.sync();
  const first = await gh.call(0);
  const refreshed = store.refresh();
  assert.equal(first.signal.aborted, true);
  first.resolve(answer({ threads: [] }));
  (await gh.call(1)).resolve(answer());
  await refreshed;
  assert.equal(reviewDataOf(store.getState()).threads.length, 1);
});

test('a mutation queued for a PR that is no longer under review is refused unsent', async () => {
  const { gh, store, move } = await ready();
  const first = store.setResolved({ threadId: 'T_1', resolved: true });
  const queued = store.setViewed({ path: 'src/a.js', viewed: true });
  const write = await gh.call(1);
  move({ target: OTHER });
  write.resolve({ resolveReviewThread: { thread: { id: 'T_1', isResolved: true } } });
  assert.deepEqual(await first, { ok: true });
  const result = await queued;
  assert.equal(result.error.code, 'stale');
  const load = await gh.call(2);
  assert.equal(load.variables.number, 8);                  // the new PR's load, not the old one's reload
  assert.equal(gh.calls.length, 3);
});

// ---- validation ---------------------------------------------------------------------

test('malformed arguments are refused before anything is queued', async () => {
  const { gh, store } = await ready();
  const line = { path: 'src/a.js', side: 'RIGHT', line: 1, body: 'x', mode: 'startReview' };
  const bad = [
    store.addComment({ ...line, side: 'UP' }),
    store.addComment({ ...line, line: 0 }),
    store.addComment({ ...line, line: 1.5 }),
    store.addComment({ ...line, startLine: 2 }),
    store.addComment({ ...line, body: '   ' }),
    store.addComment({ ...line, mode: 'later' }),
    store.addComment({ ...line, path: '/abs/a.js' }),
    store.addFileComment({ path: '', body: 'x', mode: 'commentNow' }),
    store.addComment(null),
    store.reply({ threadId: '', body: 'x' }),
    store.setResolved({ threadId: 'T_1', resolved: 'yes' }),
    store.deletePendingComment({}),
    store.editComment({ commentId: '', body: 'x' }),
    store.editComment({ commentId: 'C_5', body: '  ' }),
    store.editComment({ commentId: 'C_5' }),
    store.submitReview({ event: 'DISMISS' }),
    store.setViewed({ path: 'src\\a.js', viewed: true }),
  ];
  for (const result of await Promise.all(bad)) {
    assert.equal(result.ok, false);
    assert.ok(result.error instanceof ReviewStoreError);
    assert.equal(result.error.code, 'invalid-input');
  }
  assert.equal(gh.calls.length, 1);
});

test('dispose aborts the mutation in flight and fails the queued ones; no reload follows', async () => {
  const { gh, store, changes } = await ready();
  const running = store.setResolved({ threadId: 'T_1', resolved: true });
  const queued = store.setViewed({ path: 'src/a.js', viewed: true });
  const write = await gh.call(1);
  store.dispose();
  assert.equal(write.signal.aborted, true);
  assert.equal((await queued).error.code, 'disposed');
  write.resolve({ resolveReviewThread: { thread: { id: 'T_1', isResolved: true } } });
  await running;
  await settle();
  assert.equal(gh.calls.length, 2);
  assert.deepEqual(changes, []);
  assert.equal((await store.setViewed({ path: 'src/a.js', viewed: true })).error.code, 'disposed');
});

test('reviewTargetOf: PR previews and checkouts have a target, local reviews none', () => {
  const slug = () => ({ owner: 'o', repo: 'r' });
  const pr = { number: 7, headSha: HEAD };
  assert.equal(reviewTargetOf({ kind: 'local' }, () => { throw new Error('git must not run'); }), null);
  assert.equal(reviewTargetOf(undefined, slug), null);
  assert.deepEqual(reviewTargetOf({ kind: 'pr', pr }, slug), TARGET);
  assert.deepEqual(reviewTargetOf({ kind: 'checkout', pr, sha: 'd'.repeat(40) }, slug), { ...TARGET, headOid: 'd'.repeat(40) });
  assert.throws(() => reviewTargetOf({ kind: 'pr', pr }, () => null), /no GitHub remote.*cannot be loaded/);
  assert.throws(() => reviewTargetOf({ kind: 'pr', pr }, () => null, () => 'Several remotes point at github.com (a, b).'), /Several remotes point at github.com \(a, b\)\. Its review threads cannot be loaded/);
});

test('a pushed head cannot publish review locations for the old analysis', async () => {
  const { gh, store } = await ready();
  const refresh = store.refresh();
  const fixture = answer(); fixture.repository.pullRequest.headRefOid = 'b'.repeat(40);
  (await gh.call(1)).resolve(fixture); await refresh;
  assert.equal(store.getState().kind, 'failed');
  assert.equal(store.getState().error.code, 'stale');
  const refused = await store.addComment({ path: 'src/a.js', side: 'RIGHT', line: 10, body: 'x', mode: 'startReview' });
  assert.equal(refused.ok, false);
  assert.equal(gh.calls.length, 2);
  store.dispose();
});
