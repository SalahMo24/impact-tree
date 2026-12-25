'use strict';
// Loading PR review data: the limit on files, malformed pages and cancellation.
// Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');

const { loadPullRequestReview } = require('../src/github/pr-review-data');
const { GitHubResponseError } = require('../src/github/github-request');
const { isAnalysisCancelled, AnalysisCancelledError } = require('../src/engine/cancellation');

const TARGET = { owner: 'o', name: 'r', number: 7 };

const comment = (id, over = {}) => ({
  id: `C_${id}`, databaseId: 1000 + id, author: { login: 'bob', avatarUrl: 'https://a/bob' },
  body: `body ${id}`, createdAt: '2026-01-02T03:04:05Z', state: 'SUBMITTED', viewerDidAuthor: false, viewerCanUpdate: false,
  url: `https://github.com/o/r/pull/7#discussion_r${id}`, diffHunk: '@@ -9,2 +9,2 @@\n context\n+const x = 1;',
  commit: { oid: 'e'.repeat(40) }, originalCommit: { oid: 'e'.repeat(40) }, originalLine: 10, originalStartLine: null, ...over,
});

const thread = (id, over = {}) => ({
  id: `T_${id}`, isResolved: false, isOutdated: false, path: 'src/a.js', line: 10, originalLine: 10,
  startLine: null, originalStartLine: null, diffSide: 'RIGHT', subjectType: 'LINE',
  viewerCanResolve: true, viewerCanUnresolve: false, viewerCanReply: true,
  comments: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [comment(id)] }, ...over,
});

const page = (nodes, next = null) => ({ nodes, pageInfo: { hasNextPage: next !== null, endCursor: next } });

const pullRequest = (over = {}) => ({
  id: 'PR_1', number: 7, title: 'Title', body: 'Body', url: 'https://github.com/o/r/pull/7', state: 'OPEN', createdAt: '2026-01-05T06:07:08Z',
  author: { login: 'alice', avatarUrl: 'https://a/alice' }, viewerDidAuthor: true,
  headRefOid: 'h'.repeat(40), baseRefOid: 'b'.repeat(40), headRefName: 'feat', baseRefName: 'main',
  reviewThreads: page([thread(1)]),
  reviews: { nodes: [] },
  files: page([{ path: 'src/a.js', viewerViewedState: 'UNVIEWED' }]),
  timelineItems: { nodes: [] },
  ...over,
});

const envelope = (pr) => ({ repository: { pullRequest: pr } });
const threadsOnly = (p) => envelope({ reviewThreads: p });

/** A good answer to the overview query: clean, one passing check, no reviewers or labels. */
const overviewAnswer = (over = {}, { pr = {}, repo = {} } = {}) => ({
  repository: {
    mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerPermission: 'WRITE',
    pullRequest: {
      headRefOid: 'h'.repeat(40), isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
      isMergeQueueEnabled: false, isInMergeQueue: false,
      labels: { totalCount: 0, nodes: [] }, assignees: { totalCount: 0, nodes: [] }, milestone: null,
      reviewRequests: { totalCount: 0, nodes: [] }, latestReviews: { totalCount: 0, nodes: [] },
      ...pr,
    },
    object: { statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: 1, ...page([checkRun('lint')]) } } },
    ...repo,
    ...over,
  },
});
const checkRun = (name, over = {}) => ({
  __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: `https://github.com/o/r/runs/${name}`,
  isRequired: false, checkSuite: { app: { name: 'GitHub Actions' }, workflowRun: { workflow: { name: 'CI' } } }, ...over,
});
const contexts = (nodes, next = null, totalCount = nodes.length) => ({ totalCount, ...page(nodes, next) });
const rollup = (c) => ({ object: { statusCheckRollup: { state: 'SUCCESS', contexts: c } } });

/**
 * A client answering one fixture per call, in order; records query, variables, options.
 * The overview query and its check pages are answered from `overview` (default: one
 * good answer) and recorded in `overviewCalls`, so `calls` is the review's own requests.
 */
function fakeClient(answers, overview = [overviewAnswer()]) {
  const calls = [];
  const overviewCalls = [];
  return {
    calls,
    overviewCalls,
    async graphql(query, variables, options) {
      if (/^query ImpactTree(PullRequestOverview|OverviewChecks)\b/.test(query)) {
        overviewCalls.push({ query, variables, options });
        const next = overview[overviewCalls.length - 1];
        if (next === undefined) throw new Error('unexpected extra overview call');
        if (next instanceof Error) throw next;
        return next;
      }
      calls.push({ query, variables, options });
      const next = answers[calls.length - 1];
      if (next === undefined) throw new Error('unexpected extra call');
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

test('exhausting the file budget keeps the viewed states read and says so', async () => {
  const gh = fakeClient([
    envelope(pullRequest({ files: page([{ path: 'a', viewerViewedState: 'VIEWED' }], 'FC1') })),
  ]);
  const model = await loadPullRequestReview(gh, TARGET, { budgets: { maxFilePages: 1 } });
  assert.deepEqual([...model.viewed], [['a', 'VIEWED']]);
  assert.equal(gh.calls.length, 1);
  assert.equal(model.incomplete.length, 1);
  assert.match(model.incomplete[0], /changed files/);
});

test('a malformed node on a follow-up page is a GitHubResponseError', async () => {
  const gh = fakeClient([
    envelope(pullRequest({ reviewThreads: page([thread(1)], 'TC') })),
    threadsOnly(page([{ id: 'T_2' }])),
  ]);
  await assert.rejects(loadPullRequestReview(gh, TARGET), GitHubResponseError);
});

test('a signal aborted between pages stops the load as a cancellation', async () => {
  const controller = new AbortController();
  const gh = fakeClient([envelope(pullRequest({ reviewThreads: page([thread(1)], 'TC') }))]);
  const inner = gh.graphql;
  gh.graphql = async (...args) => { const r = await inner(...args); controller.abort(); return r; };
  await assert.rejects(loadPullRequestReview(gh, TARGET, { signal: controller.signal }), isAnalysisCancelled);
  assert.equal(gh.calls.length, 1);
});

// Overview: checks, reviewers, labels and merge state. ------------------------------

const REVIEW = [envelope(pullRequest())];

test('cancellation during the overview still rejects, and so does an aborted signal at its start', async () => {
  const controller = new AbortController();
  const gh = fakeClient(REVIEW, [overviewAnswer()]);
  const inner = gh.graphql;
  gh.graphql = async (query, ...rest) => {
    if (/ImpactTreePullRequestOverview/.test(query)) { controller.abort(); throw new AnalysisCancelledError(); }
    return inner(query, ...rest);
  };
  await assert.rejects(loadPullRequestReview(gh, TARGET, { signal: controller.signal }), isAnalysisCancelled);
  // Aborted between the review and the overview query.
  const c2 = new AbortController();
  const gh2 = fakeClient(REVIEW);
  const inner2 = gh2.graphql;
  gh2.graphql = async (...args) => { const r = await inner2(...args); c2.abort(); return r; };
  await assert.rejects(loadPullRequestReview(gh2, TARGET, { signal: c2.signal }), isAnalysisCancelled);
  assert.equal(gh2.overviewCalls.length, 0);
  // An abort while a check page is read.
  const c3 = new AbortController();
  const gh3 = fakeClient(REVIEW, [overviewAnswer(rollup(contexts([checkRun('a')], 'K1', 2))), new AnalysisCancelledError()]);
  await assert.rejects(loadPullRequestReview(gh3, TARGET, { signal: c3.signal }), isAnalysisCancelled);
  // A DOM-style AbortError is a cancellation too.
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  await assert.rejects(loadPullRequestReview(fakeClient(REVIEW, [abort]), TARGET), (e) => e === abort);
});
const model = (threads) => ({ threads });
