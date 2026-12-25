'use strict';
// The Pull Request tab's document: what GitHub sends is only ever text, and the page's security
// policy. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPullRequestHtml, pageModelOf, refsBaseOf } = require('../src/views/pr-tab/pr-overview-html');

const NONCE = 'bm9uY2UxMjM0NTY3OA==';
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

/** A normalised review model, as the store holds it. */
function reviewModel({ threads = [], pending = null, own = false, timeline = [], body = 'Fixes things.', incomplete = [], overview = CLEAN_OVERVIEW } = {}) {
  return {
    pr: { id: 'PR_7', number: 7, title: 'Make it better', body, url: 'https://x/7', state: 'OPEN', author: { login: 'alice', avatarUrl: null },
      viewerDidAuthor: own, headRefOid: 'a'.repeat(40), baseRefOid: 'c'.repeat(40), headRefName: 'feature', baseRefName: 'main' },
    threads, pendingReview: pending, viewed: new Map(), timeline, overview, incomplete,
  };
}
const ready = (model = reviewModel()) => ({ kind: 'ready', target: TARGET, model });
const PENDING_TWO = { id: 'R_1', databaseId: 1, commentCount: 2 };
// Two pending comments of the viewer's, one on a line and one on a file.
const pendingThreads = () => [
  thread(1, {}, [comment(1, { pending: true, mine: true, body: '\n  Rename this\nsecond line' })]),
  thread(2, { path: 'README.md', fileLevel: true, line: null, originalLine: null }, [comment(2, { pending: true, mine: true, body: 'Docs?' })]),
];

// A change row needing attention, as the tree hands it out.
const attentionRow = (label, relPath, pos) => ({ type: 'finding', label, pos, finding: { relPath } });
const NOTHING_LEFT = { attentionLeft: [], counts: { total: 4, left: 0, attention: 0, attentionTotal: 2 } };
const panel = (over = {}) => ({ ...NOTHING_LEFT, draft: '', error: null, busy: null, ...over });

const html = (state, over) => buildPullRequestHtml(pageModelOf(state, panel(over)), { nonce: NONCE, cspSource: 'vscode-webview://test' });
// The visible text, tags stripped.
const textOf = (doc) => doc.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]*>/g, ' ')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

test('everything GitHub sends is escaped text or sanitized markdown', () => {
  const evil = '<img src=x onerror="alert(1)"> & \'quotes\'\nline two';
  const model = reviewModel({
    body: evil,
    pending: PENDING_TWO,
    threads: [thread(1, { path: 'src/<b>.js' }, [comment(1, { pending: true, mine: true, body: evil })])],
    timeline: [{ kind: 'comment', id: 'I_1', author: { login: '<i>eve</i>', avatarUrl: null }, createdAt: '2026-01-02T03:04:05Z', body: evil, reviewState: null }],
  });
  model.pr.title = '<script>alert(1)</script>';
  model.pr.headRefName = 'x"><svg>';
  const doc = html(ready(model), { draft: '</textarea><script>bad()</script>' });
  assert.equal((doc.match(/<script/g) || []).length, 1, 'the only script element is the page\'s own');
  assert.ok(!doc.includes('<img'), 'no element from a body');
  assert.ok(!doc.includes('<svg'), 'no element from a branch name');
  assert.ok(!doc.includes('<i>eve'), 'no element from a login');
  assert.ok(!doc.includes('<b>.js'), 'no element from a path');
  assert.ok(doc.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(doc.includes('&lt;/textarea&gt;&lt;script&gt;bad()&lt;/script&gt;</textarea>'), 'the draft cannot close its textarea');
  assert.match(doc, /<div class="md" data-el="description"><p><span>\[image: image\]<\/span> &amp; 'quotes'<br>\nline two<\/p>\n<\/div>/,
    'the description is sanitized markdown: an image with no safe source is its placeholder, its handler is gone, and a single newline is a line break as GitHub draws it');
  assert.match(doc, /\.text \{ white-space: pre-wrap;/);
});

test('no inline style or event-handler attributes in any state; the CSP names the nonce', () => {
  const states = [
    { kind: 'loading', target: TARGET, previous: null },
    { kind: 'failed', target: TARGET, error: new Error('boom'), previous: null },
    ready(), ready(reviewModel({ own: true })), ready(reviewModel({ pending: PENDING_TWO, threads: pendingThreads() })),
    { kind: 'failed', target: TARGET, error: new Error('boom'), previous: reviewModel() },
  ];
  for (const state of states) {
    const doc = html(state, { attentionLeft: [attentionRow('bad', 'a.ts', 1)], counts: { total: 3, left: 2, attention: 1, attentionTotal: 1 } });
    assert.ok(!/\sstyle=/.test(doc), `${state.kind}: no style= attribute`);
    assert.ok(!/\son\w+=/.test(doc), `${state.kind}: no on…= attribute`);
    assert.match(doc, new RegExp(`script-src 'nonce-${NONCE}'`));
    assert.match(doc, new RegExp(`<script nonce="${NONCE}">`));
    assert.match(doc, /default-src 'none'; img-src https:\/\/github\.com https:\/\/\*\.githubusercontent\.com; style-src /);
  }
  assert.throws(() => buildPullRequestHtml(pageModelOf(ready(), panel()), { nonce: 'x"><script>', cspSource: 's' }), /base64/);
});
const mergeInfo = (over = {}) => ({ ...CLEAN_OVERVIEW.merge, ...over });
const overviewWith = (over = {}, merge = {}) => ({ ...CLEAN_OVERVIEW, ...over, merge: mergeInfo(merge) });
const check = (name, state, over = {}) => ({ name, context: 'CI', state, required: false, detail: null, url: `https://github.com/o/r/runs/${name}`, ...over });
const readyChecks = (items, incomplete = null, total = items.length) => ({ kind: 'ready', items, total, incomplete });
const pageOf = (overview, over = {}) => html(ready(reviewModel({ overview })), over);

test('names from GitHub in the overview are escaped; the side column follows the main one', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const doc = pageOf(overviewWith({
    checks: readyChecks([check(evil, 'failed', { context: evil, detail: evil, url: 'https://x/"><b>' })]),
    reviewers: { items: [{ name: evil, kind: 'user', state: 'APPROVED' }], more: 0 },
    labels: { items: [{ name: evil, color: null }], more: 0 },
  }, { mergeStateStatus: 'BLOCKED' }));
  assert.ok(!doc.includes('<img'), 'no element from a name');
  assert.ok(!doc.includes('"><b>'), 'no attribute breakout from a link');
  assert.ok((doc.match(/&lt;img src=x onerror=alert\(1\)&gt;/g) || []).length >= 5);
  assert.ok(doc.indexOf('class="side"') > doc.indexOf('Finish your review'));
  assert.match(doc, /@media \(max-width: 560px\) \{ \.cols \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
});

test('the overview parts have no inline style or handler in any state', () => {
  const overviews = [overviewWith(), { kind: 'failed', error: new Error('x') },
    overviewWith({ checks: readyChecks([check('a', 'failed'), check('b', 'passed')]), labels: { items: [{ name: 'x', color: 'abcdef' }], more: 0 },
      reviewers: { items: [{ name: 'a', kind: 'user', state: 'APPROVED' }], more: 0 } })];
  for (const overview of overviews) {
    const doc = pageOf(overview);
    assert.ok(!/\sstyle=/.test(doc));
    assert.ok(!/\son\w+=/.test(doc));
  }
});

test('links in a body: http(s) and mailto are anchors to their real target, anything else is text, an image is a link to it', () => {
  const body = '[ok](https://x.y/z) [mail](mailto:a@b.c) [js](javascript:alert(1)) [file](file:///etc/passwd) ![pic](https://img/a.png) ![d](data:image/png;base64,AAAA)';
  const doc = html(ready(reviewModel({ body })));
  assert.ok(doc.includes('<a href="https://x.y/z">ok</a>'));
  assert.ok(doc.includes('<a href="mailto:a@b.c">mail</a>'));
  assert.ok(doc.includes('[js](javascript:alert(1))') && !doc.includes('href="javascript'), 'a javascript: link is the written text');
  assert.ok(doc.includes('[file](file:///etc/passwd)') && !doc.includes('href="file:'));
  assert.ok(doc.includes('<a href="https://img/a.png" class="img">[image: pic]</a>'), 'an image is a link that says what it was');
  assert.ok(!doc.includes('<img') && !/href="data:/.test(doc), 'no image element, no data: target');
  assert.ok(!/data-act="openLink"[^>]*https:\/\/x\.y/.test(doc), 'a body link is not sent through the page\'s openLink message, which is for a check\'s link only');
});

test('a body adds no inline style or handler, whatever it holds: raw HTML, an aligned table, a form', () => {
  const body = '<div style="x" onclick="y()">hi</div>\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |\n\n<form><input onfocus=z></form>';
  const doc = html(ready(reviewModel({ body })));
  assert.ok(!/<[^>]*\sstyle=/.test(doc), 'no style= attribute in any tag');
  assert.ok(!/<[^>]*\son\w+=/.test(doc), 'no on…= attribute in any tag');
  assert.ok(doc.includes('<th class="ac">a</th>') && doc.includes('<td class="ar">2</td>'), 'alignment is a class');
  assert.ok(!doc.includes('<form') && !doc.includes('<input') && doc.includes('<div>hi</div>'), 'GitHub\'s HTML is sanitized: the div stays bare, the form and its input are gone');
});

test('refsBaseOf: the repository under a pull request URL, on any host; nothing for another shape', () => {
  assert.equal(refsBaseOf('https://github.com/o/r/pull/7'), 'https://github.com/o/r');
  assert.equal(refsBaseOf('https://ghe.example.com/team/repo/pull/123/'), 'https://ghe.example.com/team/repo');
  for (const url of ['https://x/7', 'https://github.com/o/r/issues/7', 'http://github.com/o/r/pull/7', 'https://github.com/o/r/pull/7/files', '']) {
    assert.equal(refsBaseOf(url), null, url);
  }
});

test('avatars: shown for the author, a commenter, a reviewer and an assignee when GitHub hosts them, asked at 40px; never from another host', () => {
  const gh = 'https://avatars.githubusercontent.com/u/1?v=4';
  const model = reviewModel({
    timeline: [{ kind: 'comment', id: 'I_1', author: { login: 'eve', avatarUrl: gh }, createdAt: '2026-01-02T03:04:05Z', body: 'hi', reviewState: null }],
    overview: overviewWith({
      reviewers: { items: [{ name: 'amy', kind: 'user', state: 'APPROVED', avatarUrl: gh }, { name: 'o/t', kind: 'team', state: 'AWAITING', avatarUrl: null }], more: 0 },
      assignees: { items: [{ login: 'bob', avatarUrl: 'https://evil.example/a.png' }, { login: 'cat', avatarUrl: gh }], more: 1 },
    }),
  });
  model.pr.author = { login: 'alice', avatarUrl: gh };
  const doc = html(ready(model));
  const img = '<img class="av" src="https://avatars.githubusercontent.com/u/1?v=4&amp;s=40" alt="">';
  assert.ok(doc.includes(`${img}<span class="who">alice</span> wants to merge`), 'header');
  assert.ok(doc.includes(`<div class="head">${img}<span class="who">alice</span> opened this pull request`), 'description');
  assert.ok(doc.includes(`<div class="head">${img}<span class="who">eve</span> commented`), 'timeline');
  assert.ok(doc.includes(`<div class="p" title="Approved">${img}<span class="n">amy</span>`), 'reviewer');
  assert.ok(doc.includes('<div class="p" title="Awaiting review"><span class="av ph"></span><span class="n">o/t</span>'), 'a team has no avatar, only the placeholder');
  assert.ok(doc.includes('<div class="p"><span class="av ph"></span><span class="n">bob</span></div>') && doc.includes(`<div class="p">${img}<span class="n">cat</span></div>`), 'assignees; not from another host');
  assert.equal((doc.match(/<img /g) || []).length, 5);
  for (const src of doc.match(/<img class="av" src="([^"]+)"/g)) assert.match(src, /src="https:\/\/avatars\.githubusercontent\.com\//);
  assert.match(textOf(doc), /Assignees bob cat 1 more assignee was not loaded\./);
  // The header's own CSP lets exactly these hosts load images.
  assert.match(doc, /img-src https:\/\/github\.com https:\/\/\*\.githubusercontent\.com;/);
});
