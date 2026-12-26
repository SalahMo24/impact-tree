'use strict';
// The review store where a person cannot reach: arguments no button sends, and the moments around a new
// analysis and a closed window. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');

const { createPullRequestReviewStore, reviewTargetOf, ReviewStoreError } = require('../src/github/pr-review-store');

const HEAD = 'a'.repeat(40);
const TARGET = Object.freeze({ owner: 'o', name: 'r', number: 7, headOid: HEAD });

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

/** One load's answer. */
const answer = () => ({ repository: { pullRequest: {
  id: 'PR_7', number: 7, title: 't', body: 'b', url: 'https://x', state: 'OPEN', author: null, viewerDidAuthor: false, headRefOid: HEAD, baseRefOid: 'c'.repeat(40), headRefName: 'f', baseRefName: 'main',
  reviewThreads: page([thread(1)]), reviews: { nodes: [] }, files: page([{ path: 'src/a.js', viewerViewedState: 'UNVIEWED' }]), timelineItems: { nodes: [] },
} } });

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
  const waiting = [];
  return {
    calls,
    graphql(query, variables, options = {}) {
      // The overview follows every review load; it answers at once so each test's own
      // calls (`calls`) stay the review's and the mutations'.
      if (/^query ImpactTreePullRequestOverview\b/.test(query)) return Promise.resolve(overviewAnswer(variables.headOid));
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

function setup() {
  const gh = fakeGitHub();
  let analysisId = 1;
  const store = createPullRequestReviewStore({ gh, getTarget: () => TARGET, getAnalysisId: () => analysisId, log: () => {} });
  const changes = [];
  store.onDidChange((c) => changes.push(c));
  return { gh, store, changes, /** A new analysis the store has not been told about yet. */ bumpGenerationQuietly() { analysisId++; } };
}

/** A store showing a loaded review. */
async function ready() {
  const env = setup();
  env.store.sync();
  (await env.gh.call(0)).resolve(answer());
  await settle();
  assert.equal(env.store.getState().kind, 'ready');
  env.changes.length = 0;
  return env;
}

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

