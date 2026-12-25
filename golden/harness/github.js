// @ts-check
'use strict';
// A scripted GitHub on 127.0.0.1: one repository (acme/shop) with one pull request under review,
// #7, whose commits, files and patches come from a real git repository. It answers REST and
// GraphQL from its own state, applies writes to that state under GitHub's rules, and refuses
// what GitHub refuses. Scenarios read what it holds afterwards (`snapshot`), so they say what the
// reviewer's actions did to GitHub, never which requests were made for it.

const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { parse, execute, fieldsOf, connection, GraphQLFailure } = require('./graphql');
const { SECRETS } = require('./system');

const OWNER = 'acme', REPO = 'shop', NUMBER = 7, VIEWER = 'rev';
const WHEN = '2026-01-02T03:04:05Z';
/** What git answered about each fixture repository; they are not changed after they are built. @type {Map<string, string|Error>} */
const READS = new Map();

/**
 * @typedef {{ by?: string|null, body: string, pending?: boolean, at?: string, locked?: boolean, on?: string }} CommentSpec
 *   `by`: a login, null for a deleted account; default the viewer. `locked`: it cannot be
 *   edited. `on`: the commit it was written on, `base` or `head` (default).
 * @typedef {object} ThreadSpec
 * @property {string} path
 * @property {number} [line] none for a file comment
 * @property {number} [startLine]
 * @property {'LEFT'|'RIGHT'} [side] default RIGHT
 * @property {boolean} [outdated]
 * @property {number} [originalLine] default `line`
 * @property {string} [code] the line an outdated thread was written on
 * @property {boolean} [resolved]
 * @property {boolean} [readOnly] the viewer may not reply or resolve
 * @property {CommentSpec[]} comments
 * @typedef {{ name: string, state?: 'SUCCESS'|'FAILURE'|'RUNNING'|'SKIPPED'|string, required?: boolean, workflow?: string, app?: string, url?: string|null,
 *   status?: boolean, description?: string }} CheckSpec `status`: a commit status, not a check run.
 * @typedef {object} GitHubSpec
 * @property {Record<string, any>} [pr] title, body, author, state, isDraft, mergeable, mergeStateStatus, …
 * @property {ThreadSpec[]} [threads]
 * @property {CheckSpec[]} [checks]
 * @property {Record<string, 'VIEWED'|'DISMISSED'>} [viewed]
 * @property {Array<{ by: string|null, body?: string, review?: string, at?: string, bot?: boolean }>} [timeline]
 * @property {string[]} [methods] merge methods allowed, default all
 * @property {string|null} [permission] default WRITE
 * @property {string[]} [scopes] what the token may do, default repo
 * @property {Array<Record<string, any>>} [others] other open pull requests, for the list
 * @property {Array<{ id: number, name: string }>} [teams] the viewer's
 *
 * @typedef {{ on: string, how: string, times?: number }} Fault `on`: a GitHub field a GraphQL request
 *   selects, or the start of a REST path (`/…`). `how`: `refuse: <message>` (GraphQL error), `rate-limit`,
 *   `http <status>`, `drop` (the connection closes, nothing applied), `lost` (applied, then the
 *   connection closes), `garbage` (not JSON), `hold` (answered at `release()`).
 */

/** @param {string|null} login @param {string} [type] */
const actor = (login, type = 'User') => (login === null ? null : { __typename: type, login, avatarUrl: `https://avatars.githubusercontent.com/${login}` });

/**
 * @param {{ origin: string, spec?: GitHubSpec }} options `origin`: the git repository GitHub
 *   holds; branch `main`, and the pull request's head at `refs/pull/7/head`.
 */
async function startGitHub({ origin, spec = {} }) {
  /** A git command that reads commits, which never change: each is run once. @param {string[]} args @returns {string} */
  const git = (...args) => {
    const key = [origin, ...args].join('\0');
    let known = READS.get(key);
    if (known === undefined) {
      try { known = execFileSync('git', args, { cwd: origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64e6 }); } catch (e) { known = /** @type {Error} */ (e); }
      READS.set(key, known);
    }
    if (known instanceof Error) throw known;
    return known;
  };
  const oid = (/** @type {string} */ ref) => git('rev-parse', `${ref}^{commit}`).trim();
  const base = oid('main');
  let head = oid(`refs/pull/${NUMBER}/head`);
  const pr = { title: 'Discount on large carts', body: 'Adds a discount.', author: 'ann', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    reviewDecision: null, queue: false, milestone: null, labels: [], assignees: [], requested: [], reviews: [], ...spec.pr };
  let seq = 0;
  const id = (/** @type {string} */ kind) => `${kind}_${++seq}`;

  /** @type {Array<{ id: string, by: string|null, state: string, body: string, commit: string, at: string }>} */
  const reviews = pr.reviews.map((/** @type {any} */ r) => ({ id: id('R'), body: '', commit: head, at: WHEN, ...r }));
  /** The viewer's unsubmitted review. @type {{ id: string, by: string, state: string, body: string, commit: string, at: string }|null} */
  let pending = null;
  const startPending = (/** @type {string} */ commit) => (pending = { id: id('R'), by: VIEWER, state: 'PENDING', body: '', commit, at: WHEN });
  /** @param {CommentSpec} c */
  const comment = (c) => {
    if (c.pending && !pending) startPending(head);
    return { id: id('C'), by: c.by === undefined ? VIEWER : c.by, body: c.body, pending: !!c.pending, at: c.at || WHEN, locked: !!c.locked, commit: head, original: c.on === 'base' ? base : head };
  };
  /** @type {any[]} */
  const threads = (spec.threads || []).map((t) => ({ side: 'RIGHT', ...t, id: id('T'), comments: t.comments.map(comment) }));
  /** @type {Map<string, string>} */
  const viewed = new Map(Object.entries(spec.viewed || {}));
  /** @type {{ method: string, commit: string }|null} */
  let merged = null;
  let writes = 0;

  /** The pull request's files, from git. @param {string} at */
  const filesAt = (at) => {
    const out = [];
    const text = git('diff', '--no-color', '--find-renames', '--full-index', `${base}...${at}`);
    for (const part of text.split(/^(?=diff --git )/m)) {
      const name = /^\+\+\+ b\/(.+)$/m.exec(part) || /^--- a\/(.+)$/m.exec(part) || /^rename to (.+)$/m.exec(part) || /^diff --git a\/.+ b\/(.+)$/m.exec(part);
      if (!name) continue;
      const from = /^rename from (.+)$/m.exec(part);
      const patch = part.includes('\n@@') ? part.slice(part.indexOf('\n@@') + 1).replace(/\n$/, '') : undefined;
      out.push({ filename: name[1], status: /^new file/m.test(part) ? 'added' : /^deleted file/m.test(part) ? 'removed' : from ? 'renamed' : 'modified',
        ...(from ? { previous_filename: from[1] } : {}), ...(patch ? { patch } : {}), sha: (/^index \w+\.\.(\w+)/m.exec(part) || [])[1], additions: 0, deletions: 0 });
    }
    return out;
  };
  let files = filesAt(head);

  /** The hunk a line of a file's diff is in, or -1. @param {string} path @param {string} side @param {number} line */
  const hunkOf = (path, side, line) => {
    const file = files.find((f) => f.filename === path);
    let hunk = -1, found = -1, left = 0, right = 0;
    for (const l of file && file.patch ? file.patch.split('\n') : []) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
      if (h) { hunk++; left = Number(h[1]); right = Number(h[2]); continue; }
      if (l[0] !== '+' && side === 'LEFT' && left === line) found = hunk;
      if (l[0] !== '-' && side === 'RIGHT' && right === line) found = hunk;
      if (l[0] !== '+') left++;
      if (l[0] !== '-') right++;
    }
    return found;
  };

  // ---- GraphQL ------------------------------------------------------------------------------
  const refuse = (/** @type {string} */ message, type = 'UNPROCESSABLE') => { throw new GraphQLFailure(message, type); };
  const commentNode = (/** @type {any} */ t, /** @type {any} */ c) => ({
    __typename: 'PullRequestReviewComment', id: c.id, databaseId: Number(c.id.slice(2)), author: actor(c.by), body: c.body, createdAt: c.at, state: c.pending ? 'PENDING' : 'SUBMITTED',
    viewerDidAuthor: c.by === VIEWER, viewerCanUpdate: c.by === VIEWER && !c.locked, viewerCanDelete: c.by === VIEWER, url: `https://github.com/${OWNER}/${REPO}/pull/${NUMBER}#${c.id}`,
    diffHunk: t.line || t.originalLine ? `@@ -1 +1 @@\n ${t.code || 'the line'}` : '', commit: { __typename: 'Commit', oid: c.commit }, originalCommit: { __typename: 'Commit', oid: c.original },
    originalLine: t.originalLine ?? t.line ?? null, originalStartLine: t.startLine ?? null, line: t.outdated ? null : t.line ?? null, startLine: t.startLine ?? null, path: t.path, outdated: !!t.outdated,
  });
  const threadNode = (/** @type {any} */ t) => ({
    __typename: 'PullRequestReviewThread', id: t.id, isResolved: !!t.resolved, isOutdated: !!t.outdated, path: t.path, line: t.outdated ? null : t.line ?? null, originalLine: t.originalLine ?? t.line ?? null,
    startLine: t.startLine ?? null, originalStartLine: t.startLine ?? null, diffSide: t.side, subjectType: t.line || t.originalLine ? 'LINE' : 'FILE',
    viewerCanResolve: !t.readOnly && !t.resolved, viewerCanUnresolve: !t.readOnly && !!t.resolved, viewerCanReply: !t.readOnly,
    comments: connection('PullRequestReviewComment', t.comments.map((/** @type {any} */ c) => commentNode(t, c))),
  });
  const reviewNode = (/** @type {any} */ r) => ({
    __typename: 'PullRequestReview', id: r.id, databaseId: Number(r.id.slice(2)), author: actor(r.by), body: r.body, createdAt: r.at, state: r.state,
    commit: { __typename: 'Commit', oid: r.commit },
    comments: r === pending ? { __typename: 'C', totalCount: threads.flatMap((t) => t.comments).filter((/** @type {any} */ c) => c.pending).length } : { __typename: 'C', totalCount: 0 },
  });
  const teamField = (/** @type {string} */ value) => () => ((spec.scopes || ['repo']).includes('read:org') ? value
    : refuse("Your token has not been granted the required scopes to execute this query. The field requires one of the following scopes: ['read:org'].", 'INSUFFICIENT_SCOPES'));
  const checkNode = (/** @type {CheckSpec} */ c) => {
    const s = c.state || 'SUCCESS';
    const url = c.url === undefined ? `https://ci.example/${encodeURIComponent(c.name)}` : c.url;
    if (c.status) return { __typename: 'StatusContext', context: c.name, state: s, targetUrl: url, description: c.description || null, isRequired: !!c.required };
    return { __typename: 'CheckRun', name: c.name, status: s === 'RUNNING' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: s === 'RUNNING' ? null : s, detailsUrl: url, isRequired: !!c.required,
      checkSuite: { __typename: 'CheckSuite', app: c.app ? { __typename: 'App', name: c.app } : null, workflowRun: c.workflow ? { __typename: 'WorkflowRun', workflow: { __typename: 'Workflow', name: c.workflow } } : null } };
  };
  const pullNode = () => ({
    __typename: 'PullRequest', id: 'PR_7', number: NUMBER, title: pr.title, body: pr.body, url: `https://github.com/${OWNER}/${REPO}/pull/${NUMBER}`, state: pr.state, createdAt: WHEN,
    author: actor(pr.author), viewerDidAuthor: pr.author === VIEWER, headRefOid: head, baseRefOid: base, headRefName: 'discount', baseRefName: 'main',
    isDraft: pr.isDraft, mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus, reviewDecision: pr.reviewDecision, isMergeQueueEnabled: pr.queue, isInMergeQueue: false,
    mergeCommit: merged ? { __typename: 'Commit', oid: merged.commit } : null,
    milestone: pr.milestone ? { __typename: 'Milestone', title: pr.milestone } : null,
    labels: connection('Label', pr.labels.map((/** @type {any} */ l) => ({ __typename: 'Label', name: l, color: 'd73a4a' }))),
    assignees: connection('User', pr.assignees.map((/** @type {string} */ a) => actor(a))),
    reviewRequests: connection('ReviewRequest', pr.requested.map((/** @type {any} */ r) => ({ __typename: 'ReviewRequest',
      requestedReviewer: r.team ? { __typename: 'Team', name: teamField(r.team), combinedSlug: teamField(`${OWNER}/${r.team}`) } : actor(r) }))),
    latestReviews: connection('PullRequestReview', reviews.filter((r, i) => !reviews.slice(i + 1).some((x) => x.by === r.by)).map(reviewNode)),
    reviews: (/** @type {any} */ { states, first, last }) => connection('PullRequestReview', [...reviews, ...(pending ? [pending] : [])].filter((r) => !states || [states].flat().includes(r.state)).map(reviewNode))({ first, last }),
    reviewThreads: connection('PullRequestReviewThread', threads.map(threadNode)),
    files: connection('PullRequestChangedFile', files.map((f) => ({ __typename: 'PullRequestChangedFile', path: f.filename, viewerViewedState: viewed.get(f.filename) || 'UNVIEWED' }))),
    timelineItems: connection('PullRequestTimelineItems', [...(spec.timeline || []).map((e, i) => ({ __typename: e.review ? 'PullRequestReview' : 'IssueComment', id: `E_${i}`, author: actor(e.by), createdAt: e.at || WHEN, body: e.body || '',
      ...(e.review ? { state: e.review } : {}) })), ...reviews.filter((r) => !pr.reviews.some((/** @type {any} */ x) => x.by === r.by && x.state === r.state)).map(reviewNode)]),
  });
  const methods = spec.methods || ['MERGE', 'SQUASH', 'REBASE'];
  const permission = spec.permission === undefined ? 'WRITE' : spec.permission;
  const query = () => ({ __typename: 'Query', repository: (/** @type {any} */ a) => (a.owner !== OWNER || a.name !== REPO ? refuse(`Could not resolve to a Repository with the name '${a.owner}/${a.name}'.`, 'NOT_FOUND') : {
    __typename: 'Repository', mergeCommitAllowed: methods.includes('MERGE'), squashMergeAllowed: methods.includes('SQUASH'), rebaseMergeAllowed: methods.includes('REBASE'), viewerPermission: permission,
    pullRequest: (/** @type {any} */ p) => (p.number === NUMBER ? pullNode() : refuse(`Could not resolve to a PullRequest with the number of ${p.number}.`, 'NOT_FOUND')),
    // Checks belong to a commit: only the head under review at the start has any.
    object: (/** @type {any} */ o) => ({ __typename: 'Commit', oid: o.oid, statusCheckRollup: spec.checks && o.oid === startHead
      ? { __typename: 'StatusCheckRollup', state: 'SUCCESS', contexts: connection('StatusCheckRollupContext', spec.checks.map(checkNode)) } : null }),
  }) });
  const startHead = head;

  const threadOf = (/** @type {string} */ i) => threads.find((t) => t.id === i) || refuse(`Could not resolve to a node with the global id of '${i}'`, 'NOT_FOUND');
  const mine = (/** @type {string} */ i) => (pending && pending.id === i ? pending : refuse(`Could not resolve to a node with the global id of '${i}'`, 'NOT_FOUND'));
  const commentOf = (/** @type {string} */ i) => {
    for (const t of threads) for (const c of t.comments) if (c.id === i) return c.by === VIEWER ? { t, c } : refuse('You do not have permission to change this comment', 'FORBIDDEN');
    return refuse(`Could not resolve to a node with the global id of '${i}'`, 'NOT_FOUND');
  };
  /** @param {any} r @param {string} event @param {string} body */
  const submit = (r, event, body) => {
    if (event !== 'COMMENT' && pr.author === VIEWER) refuse(`Can not ${event === 'APPROVE' ? 'approve' : 'request changes on'} your own pull request`);
    const drafts = threads.flatMap((t) => t.comments).filter((/** @type {any} */ c) => c.pending);
    if (event !== 'APPROVE' && !body && !(event === 'COMMENT' && drafts.length)) refuse('Body cannot be blank');
    for (const c of drafts) c.pending = false;
    Object.assign(r, { state: { COMMENT: 'COMMENTED', APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED' }[event], body: body || '' });
    reviews.push(r);
    pending = null;
  };
  const addThread = (/** @type {any} */ n, /** @type {string} */ reviewId) => {
    mine(reviewId);
    if (!files.some((f) => f.filename === n.path)) refuse(`Path ${n.path} is not in the pull request`);
    if (!String(n.body || '').trim()) refuse('Body cannot be blank');
    /** @type {Record<string, any>} */
    const place = n.subjectType === 'FILE' ? {} : { line: n.line, side: n.side || 'RIGHT', ...(n.startLine ? { startLine: n.startLine, startSide: n.startSide || n.side || 'RIGHT' } : {}) };
    if (n.subjectType !== 'FILE') {
      const hunk = hunkOf(n.path, place.side, n.line);
      if (hunk < 0 || (n.startLine && (n.startLine >= n.line || hunkOf(n.path, place.startSide, n.startLine) !== hunk))) refuse('Line could not be resolved');
    }
    const t = { side: 'RIGHT', path: n.path, ...place, id: id('T'), comments: [comment({ body: n.body, pending: true })] };
    threads.push(t);
    return t;
  };
  const inPull = (/** @type {any} */ n) => { if (n.pullRequestId !== 'PR_7') refuse('Could not resolve to a node', 'NOT_FOUND'); };
  const payload = (/** @type {Record<string, any>} */ fields) => ({ __typename: 'Payload', clientMutationId: null, ...fields });
  const setViewed = (/** @type {boolean} */ on) => (/** @type {any} */ { input: n }) => {
    inPull(n);
    if (!files.some((f) => f.filename === n.path)) refuse(`Path ${n.path} is not in the pull request`);
    if (on) viewed.set(n.path, 'VIEWED'); else viewed.delete(n.path);
    return payload({ pullRequest: pullNode() });
  };
  /** @type {Record<string, any>} */
  const mutation = { __typename: 'Mutation',
    addPullRequestReview: (/** @type {any} */ { input: n }) => {
      inPull(n);
      if (pending) refuse('User can only have one pending review per pull request');
      const r = startPending(n.commitOID || head);
      try {
        for (const t of n.threads || []) addThread({ subjectType: 'LINE', ...t }, r.id);
        if (n.event) submit(r, n.event, n.body);
      } catch (e) { pending = null; throw e; }
      return payload({ pullRequestReview: reviewNode(r) });
    },
    addPullRequestReviewThread: (/** @type {any} */ { input: n }) => payload({ thread: threadNode(addThread(n, n.pullRequestReviewId)) }),
    addPullRequestReviewThreadReply: (/** @type {any} */ { input: n }) => {
      const t = threadOf(n.pullRequestReviewThreadId);
      if (n.pullRequestReviewId) mine(n.pullRequestReviewId); else if (pending) refuse('User can only have one pending review per pull request');
      const c = comment({ body: n.body, pending: !!n.pullRequestReviewId });
      t.comments.push(c);
      return payload({ comment: commentNode(t, c) });
    },
    resolveReviewThread: (/** @type {any} */ { input: n }) => { const t = threadOf(n.threadId); t.resolved = true; return payload({ thread: threadNode(t) }); },
    unresolveReviewThread: (/** @type {any} */ { input: n }) => { const t = threadOf(n.threadId); t.resolved = false; return payload({ thread: threadNode(t) }); },
    deletePullRequestReviewComment: (/** @type {any} */ { input: n }) => {
      const { t, c } = commentOf(n.id);
      t.comments.splice(t.comments.indexOf(c), 1);
      if (!t.comments.length) threads.splice(threads.indexOf(t), 1);
      return payload({ pullRequestReview: null });
    },
    updatePullRequestReviewComment: (/** @type {any} */ { input: n }) => { const { t, c } = commentOf(n.pullRequestReviewCommentId); c.body = n.body; return payload({ pullRequestReviewComment: commentNode(t, c) }); },
    submitPullRequestReview: (/** @type {any} */ { input: n }) => { const r = mine(n.pullRequestReviewId); submit(r, n.event, n.body); return payload({ pullRequestReview: reviewNode(r) }); },
    deletePullRequestReview: (/** @type {any} */ { input: n }) => {
      const r = mine(n.pullRequestReviewId);
      for (const t of [...threads]) { t.comments = t.comments.filter((/** @type {any} */ c) => !c.pending); if (!t.comments.length) threads.splice(threads.indexOf(t), 1); }
      pending = null;
      return payload({ pullRequestReview: reviewNode(r) });
    },
    markFileAsViewed: setViewed(true), unmarkFileAsViewed: setViewed(false),
    mergePullRequest: (/** @type {any} */ { input: n }) => {
      inPull(n);
      if (n.expectedHeadOid && n.expectedHeadOid !== head) refuse('Head branch was modified. Review and try the merge again.');
      if (pr.state !== 'OPEN' || pr.mergeStateStatus === 'BLOCKED') refuse('Pull request is not mergeable');
      merged = { method: n.mergeMethod || 'MERGE', commit: 'abcdef1'.padEnd(40, '0') };
      pr.state = 'MERGED';
      return payload({ pullRequest: pullNode() });
    } };

  // ---- REST ---------------------------------------------------------------------------------
  const rest = (/** @type {any} */ p) => ({
    number: p.number, title: p.title, state: p.state || 'open', merged_at: null, draft: !!p.draft, html_url: `https://github.com/${OWNER}/${REPO}/pull/${p.number}`, updated_at: WHEN,
    user: p.author ? { login: p.author, avatar_url: `https://avatars.githubusercontent.com/${p.author}` } : null,
    head: { ref: p.ref || 'discount', sha: p.sha || head, repo: { full_name: p.fork || `${OWNER}/${REPO}` } }, base: { ref: 'main', sha: base, repo: { full_name: `${OWNER}/${REPO}` } },
    changed_files: files.length, requested_reviewers: (p.reviewers || []).map((/** @type {string} */ login) => ({ login })), requested_teams: p.teams || [],
  });
  const restPr = () => rest({ number: NUMBER, title: pr.title, author: pr.author, draft: pr.isDraft });
  /** @param {URL} url @returns {{ status: number, json?: any, raw?: string }} */
  function restAnswer(url) {
    const page = Number(url.searchParams.get('page') || 1), per = Number(url.searchParams.get('per_page') || 30);
    const paged = (/** @type {any[]} */ list) => ({ status: 200, json: list.slice((page - 1) * per, page * per) });
    if (url.pathname === '/user/teams') return paged(spec.teams || []);
    const at = `/repos/${OWNER}/${REPO}`;
    if (!url.pathname.startsWith(`${at}/`)) return { status: 404, json: { message: 'Not Found' } };
    const rel = decodeURIComponent(url.pathname.slice(at.length));
    if (rel === '/pulls') return paged([restPr(), ...(spec.others || []).map(rest)]);
    if (rel === `/pulls/${NUMBER}`) return { status: 200, json: restPr() };
    if (rel === `/pulls/${NUMBER}/files`) return paged(files);
    if (rel.startsWith('/compare/')) return { status: 200, json: { merge_base_commit: { sha: base } } };
    if (rel.startsWith('/contents/')) {
      try { return { status: 200, raw: git('show', `${url.searchParams.get('ref')}:${rel.slice('/contents/'.length)}`) }; } catch { return { status: 404, json: { message: 'Not Found' } }; }
    }
    return { status: 404, json: { message: 'Not Found' } };
  }

  // ---- the server ---------------------------------------------------------------------------
  /** @type {Fault[]} */
  const faults = [];
  /** @type {Array<() => void>} */
  let held = [];
  let active = 0;
  let requests = 0;
  /** @param {any} body @param {ReturnType<typeof parse>|null} request @returns {{ status: number, json: any }} */
  function graphqlAnswer(body, request) {
    try {
      if (!request) throw new GraphQLFailure('A query attribute must be specified');
      if (request.kind === 'mutation') writes++;
      return { status: 200, json: { data: execute(request, request.kind === 'mutation' ? mutation : query(), body.variables || {}) } };
    } catch (e) {
      if (!(e instanceof GraphQLFailure)) throw e;
      return { status: 200, json: { data: null, errors: [{ message: e.message, ...(e.type ? { type: e.type } : {}) }] } };
    }
  }
  const server = http.createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { text += d; });
    req.on('end', async () => {
      requests++;
      active++;
      try {
        const url = new URL(req.url || '/', 'http://github');
        if (req.headers.authorization !== `Bearer ${SECRETS.GITHUB_TOKEN}`) { res.writeHead(401).end('{"message":"Bad credentials"}'); return; }
        const isGraphql = url.pathname === '/graphql';
        const body = isGraphql ? JSON.parse(text) : null;
        const request = isGraphql ? parse(body.query) : null;
        const names = request ? fieldsOf(request) : new Set();
        const fault = faults.find((f) => (f.times === undefined || f.times > 0) && (f.on.startsWith('/') ? !isGraphql && url.pathname.includes(f.on) : names.has(f.on)));
        if (fault && fault.times !== undefined) fault.times--;
        const how = fault ? fault.how : '';
        if (how === 'hold') { active--; await new Promise((r) => { held.push(() => r(undefined)); }); active++; }
        if (how === 'drop') { req.socket.destroy(); return; }
        const status = /^http (\d+)$/.exec(how);
        if (status) { res.writeHead(Number(status[1])).end('{"message":"scripted"}'); return; }
        if (how === 'garbage') { res.writeHead(200, { 'content-type': 'application/json' }).end('<html>'); return; }
        if (how === 'rate-limit' && !isGraphql) { res.writeHead(403, { 'x-ratelimit-remaining': '0' }).end('{}'); return; }
        const answer = how === 'rate-limit' ? { status: 200, json: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] } }
          : how.startsWith('refuse: ') ? { status: 200, json: { data: null, errors: [{ type: 'UNPROCESSABLE', message: how.slice(8) }] } }
            : isGraphql ? graphqlAnswer(body, request) : restAnswer(url);
        if (how === 'lost') { req.socket.destroy(); return; }
        if ('raw' in answer && answer.raw !== undefined) res.writeHead(200, { 'content-type': 'application/vnd.github.raw+json' }).end(answer.raw);
        else res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.json));
      } catch (e) { broken = /** @type {Error} */ (e); res.writeHead(500).end('{}'); } finally { active--; }
    });
  });
  /** A fault of this fake, never the system's: raised by the runner. @type {Error|null} */
  let broken = null;
  await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(undefined)); });

  return {
    url: `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`,
    base, head: startHead,
    /** Requests being answered (held ones are not) and how many came in all. */
    activity: () => ({ active, requests }),
    problem: () => broken,
    /** @param {Fault} fault */
    fault(fault) { faults.push({ ...fault }); },
    clearFaults() { faults.length = 0; },
    release() { const all = held; held = []; faults.splice(0, faults.length, ...faults.filter((f) => f.how !== 'hold')); all.forEach((go) => go()); },
    holding: () => held.length,
    /** Someone else's change on GitHub. @param {{ pr?: Record<string, any>, push?: boolean, thread?: ThreadSpec, viewed?: Record<string, string>, resolve?: number, edit?: [number, string] }} change */
    change(change) {
      Object.assign(pr, change.pr || {});
      if (change.push) {
        // The commit is new; the ref stays, since other scenarios use the repository too.
        head = git('-c', 'user.name=golden', '-c', 'user.email=golden@example.com', 'commit-tree', `${head}^{tree}`, '-p', head, '-m', 'pushed later').trim();
        files = filesAt(head);
      }
      if (change.thread) threads.push({ side: 'RIGHT', ...change.thread, id: id('T'), comments: change.thread.comments.map(comment) });
      for (const [p, state] of Object.entries(change.viewed || {})) { if (state === 'UNVIEWED') viewed.delete(p); else viewed.set(p, state); }
      if (change.resolve !== undefined) threads[change.resolve].resolved = true;
      if (change.edit) threads[change.edit[0]].comments[0].body = change.edit[1];
    },
    /** What GitHub holds: the outcome scenarios assert. */
    snapshot: () => ({
      state: pr.state, merged: merged && merged.method, writes,
      pending: pending ? { commit: pending.commit, comments: threads.flatMap((t) => t.comments).filter((/** @type {any} */ c) => c.pending).length } : null,
      reviews: reviews.slice(pr.reviews.length).map((r) => ({ by: r.by, state: r.state, body: r.body, commit: r.commit })),
      threads: threads.map((t) => ({ path: t.path, side: t.side, line: t.line ?? null, startLine: t.startLine ?? null, startSide: t.startLine ? t.startSide || t.side : null, resolved: !!t.resolved, outdated: !!t.outdated,
        comments: t.comments.map((/** @type {any} */ c) => `${c.by}${c.pending ? ' (pending)' : ''}: ${c.body}`) })),
      viewed: Object.fromEntries(viewed),
    }),
    async close() { held.forEach((go) => go()); server.closeAllConnections(); await new Promise((r) => { server.close(() => r(undefined)); }); },
  };
}

module.exports = { startGitHub, OWNER, REPO, NUMBER, VIEWER };
