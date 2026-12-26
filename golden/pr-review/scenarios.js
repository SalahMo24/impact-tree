// @ts-check
'use strict';
// Golden scenarios of the pull request review (SPEC.md): the extension in an editor window, a
// scripted GitHub and a real git clone. Rows are data; pr-review.golden.test.js runs them.
//
// given  the repository, what GitHub holds, and the window's settings
// from   what the reviewer has done already: START below
// when   steps: [action, argument]; actions by the words on the button (golden/harness/editor/host.js),
//        `github` for someone else's change, `fault`/`repair`/`release` for GitHub's trouble
// then   page {shows, hides, buttons, …}  the Pull Request tab
//        github     what GitHub holds; window  messages, status bar, editor; tree  row label → its words
//        threads, 'commentable <file>[@base]', 'document <file>[@base]', 'rowActions <row>'
//        drawn <file>  the diff draws exactly the threads GitHub holds, with their state
//        saysNothing  no error, warning or question was shown

const { unordered, matches, someItem, ABSENT } = require('../harness/expect');
const { SHOP, DOCS, MANY, ODD, HEAD } = require('./repos');

/** @typedef {{ id: string, req: string, name: string, given: Parameters<import('../harness/window').openWindow>[0], from: keyof typeof START, when: Array<[string, any?]>, then: Record<string, any> }} Row */

/** @type {Array<[string, any?]>} */
const PREVIEW = [['answers', ['Preview impact']], ['clickRow', '#7']];
/** @type {Array<[string, any?]>} */
const CHECKOUT = [['answers', ['Check out and analyse', 'Check out']], ['clickRow', '#7']];
/** @type {[string, any?]} */
const OPEN_CART = ['clickRow', 'cart.ts'];
const START = {
  list: /** @type {Array<[string, any?]>} */ ([]),
  preview: PREVIEW,
  diff: [...PREVIEW, OPEN_CART],
  checkout: CHECKOUT,
  checkoutDiff: [...CHECKOUT, OPEN_CART],
};

const CART = 'src/cart.ts';
/** What GitHub holds beside the shop. @param {import('../harness/github').GitHubSpec} [github] @param {Record<string, any>} [settings] */
const shop = (github = {}, settings = {}) => ({ repo: SHOP, github, settings });
/** Nothing stands against approving. @param {import('../harness/github').GitHubSpec} [github] */
const docs = (github = {}) => ({ repo: DOCS, github });
/** @param {Record<string, any>} pr @param {import('../harness/github').GitHubSpec} [more] */
const pr = (pr, more = {}) => shop({ pr, ...more });
const thread = (/** @type {string} */ body, more = {}) => ({ path: CART, line: 3, comments: [{ by: 'bob', body }], ...more });
const WHY = thread('Why 0.9?');
/** The viewer's pending review with these comments on line 3. @param {...string} bodies */
const pendingOn3 = (...bodies) => bodies.map((body) => thread(body, { comments: [{ body, pending: true }] }));
const suggestion = (/** @type {string} */ text) => `\`\`\`suggestion\n${text}\n\`\`\``;
const EMPTY_SUGGESTION = '```suggestion\n```';
const box = (/** @type {number} */ from, to = from, more = {}) => /** @type {[string, any]} */ (['openBox', { path: CART, from, to, ...more }]);
const send = (/** @type {string} */ title, /** @type {string} */ text, thread = '') => /** @type {[string, any]} */ (['send', { thread, text, title }]);
const onThread = (/** @type {string} */ thread, /** @type {string} */ title) => /** @type {[string, any]} */ (['threadAction', { thread, title }]);
const onComment = (/** @type {string} */ comment, /** @type {string} */ title, /** @type {string|undefined} */ text = undefined) => /** @type {[string, any]} */ (['commentAction', { comment, title, ...(text === undefined ? {} : { text }) }]);
const fault = (/** @type {string} */ on, /** @type {string} */ how, /** @type {number|undefined} */ times = undefined) => /** @type {[string, any]} */ (['fault', { on, how, ...(times ? { times } : {}) }]);
const tick = (/** @type {string} */ row, on = true) => /** @type {[string, any]} */ (['tick', { row, on }]);
const said = (/** @type {string|RegExp} */ m) => ({ messages: someItem(m instanceof RegExp ? matches(m) : m) });
const lacksText = 'Your text is still in the comment box.';
const review = (/** @type {string} */ state, body = '') => ({ by: 'rev', state, body, commit: '{head}' });

/** @type {Row[]} */
const scenarios = [];
/** @param {string} id @param {string} req @param {string} name @param {Row['given']} given @param {Row['from']} from @param {Row['when']} when @param {Row['then']} then */
const row = (id, req, name, given, from, when, then) => { scenarios.push({ id, req, name, given, from, when, then }); };

// ---- the Pull Request tab: opening, loading, failing ----------------------------------------
row('TAB-01', 'R-TAB-1', 'previewing a pull request opens its tab beside the focus', shop({ threads: [WHY] }), 'preview', [], {
  window: { tabs: ['Pull Request #7'], focused: false },
  page: { shows: ['Discount on large carts #7', 'Open', 'ann wants to merge into main from discount', 'ann opened this pull request 2026-01-02 03:04', 'Adds a discount.'],
    links: { 'Open on GitHub': 'https://github.com/acme/shop/pull/7' }, buttons: { Refresh: 'enabled' }, images: someItem('https://avatars.githubusercontent.com/ann?s=40') } });
row('TAB-02', 'R-TAB-1', 'with the setting off the tab opens only when asked', shop({}, { 'impactTree.openPullRequestTab': false }), 'preview', [['ping']], { window: { tabs: [] } });
row('TAB-03', 'R-TAB-1', 'the command opens the tab', shop({}, { 'impactTree.openPullRequestTab': false }), 'preview', [['palette', 'Open pull request tab']], { window: { tabs: ['Pull Request #7'], focused: true } });
row('TAB-04', 'R-TAB-1', 'asking again keeps one tab and brings it forward', shop(), 'preview', [['palette', 'Open pull request tab']], { window: { tabs: ['Pull Request #7'], focused: true } });
row('TAB-05', 'R-TAB-2', 'while GitHub has not answered the tab says it is loading', shop(), 'list', [fault('reviewThreads', 'hold'), ...PREVIEW], { page: { shows: ['Loading pull request #7 from GitHub…'], hides: ['No '] } });
row('TAB-06', 'R-TAB-2', 'a failed load says why and claims nothing about the review', shop(), 'list', [fault('reviewThreads', 'refuse: scripted trouble'), ...PREVIEW], {
  page: { shows: ['Could not load the review from GitHub:', 'scripted trouble'], hides: ['Reviewers', 'Finish your review'], buttons: { Retry: 'enabled' } }, window: { ...said(/^warning: .*review threads.*could not be loaded.*scripted trouble/), summary: matches(/⚠ threads not loaded/) } });
row('TAB-07', 'R-TAB-2', 'Retry loads it once GitHub answers', shop(), 'list', [fault('reviewThreads', 'refuse: scripted trouble'), ...PREVIEW, ['repair'], ['click', 'Retry']], { page: { shows: ['Discount on large carts #7'], hides: ['Could not load'] } });
row('TAB-08', 'R-TAB-3', 'Refresh shows what others did since', shop(), 'diff', [['github', { thread: WHY, pr: { title: 'Bigger discount' } }], ['click', 'Refresh']], { page: { shows: ['Bigger discount #7', '1 thread is unresolved'] }, threads: [{ comments: [{ by: 'bob', body: 'Why 0.9?' }] }] });
row('TAB-09', 'R-TAB-3', 'a running refresh keeps the last review and cannot be started twice', shop(), 'preview', [fault('reviewThreads', 'hold'), ['click', 'Refresh']], { page: { shows: ['Refreshing from GitHub…', 'Discount on large carts #7'], buttons: { 'Refreshing…': 'disabled' } } });
row('TAB-10', 'R-TAB-3', 'a failed refresh keeps the last review and says it failed', shop({ threads: [WHY] }), 'diff', [fault('reviewThreads', 'refuse: scripted trouble'), ['click', 'Refresh']], { page: { shows: ['scripted trouble', 'Discount on large carts #7', '1 thread is unresolved'], buttons: { Retry: 'enabled' } }, threads: [{ label: 'Unresolved' }] });
row('TAB-11', 'R-TAB-3', 'a push since the analysis is not shown as this review', shop(), 'preview', [['github', { push: true }], ['click', 'Refresh']], { page: { shows: ['the pull request head changed; refresh the analysis before reviewing it'] } });
row('TAB-12', 'R-TAB-1', 'leaving the review closes its tab and its comments', shop({ threads: [WHY] }), 'diff', [['git', ['commit', '--allow-empty', '-qm', 'mine']], ['clickRow', 'Review something else…'], ['clickRow', 'Branch vs base']], { window: { tabs: [] }, github: { writes: 0 } });

// ---- GitHub's trouble, wherever the review reads ---------------------------------------------
for (const [id, how, shows] of /** @type {Array<[string, string, string|RegExp]>} */ ([
  ['NET-01', 'http 401', 'GitHub rejected the token (401) — sign in again'], ['NET-02', 'rate-limit', 'GitHub rate limit reached'],
  ['NET-03', 'http 502', /GitHub 502 on/], ['NET-04', 'garbage', /unexpected response from/],
  ['NET-05', 'drop', 'GitHub could not be reached'],
])) row(id, 'R-NET-1', `a load answered with "${how}" fails in words`, shop(), 'list', [fault('reviewThreads', how), ...PREVIEW], { page: { shows: [shows], buttons: { Retry: 'enabled' } } });
row('NET-06', 'R-NET-2', 'a file read cut off once is asked for again', shop(), 'list', [fault('/contents/src/price.ts', 'drop', 1), ...PREVIEW], { tree: { twice: matches(/./) }, saysNothing: true });
row('NET-07', 'R-NET-3', 'after a rejected token, signing in again and Retry bring the review back', shop(), 'preview', [fault('reviewThreads', 'http 401'), ['click', 'Refresh'], ['repair'], ['clickRow', 'Review something else…'], ['answers', ['Allow']], ['clickRow', 'Sign in to GitHub'], ['click', 'Retry']], { page: { shows: ['Discount on large carts #7'], hides: ['Could not load'] } });

// ---- what the tab shows ----------------------------------------------------------------------
row('SHOW-01', 'R-SHOW-1', 'a merged pull request', pr({ state: 'MERGED' }), 'preview', [], { page: { shows: ['Merged ann wants', '✓ Merged.'], buttons: { 'Merge…': ABSENT } } });
row('SHOW-02', 'R-SHOW-1', 'a closed pull request', pr({ state: 'CLOSED' }), 'preview', [], { page: { shows: ['Closed ann wants', 'Closed without merging.'], buttons: { 'Merge…': ABSENT } } });
row('SHOW-03', 'R-SHOW-1', 'no description, a deleted author, nobody and nothing set', pr({ body: ' ', author: null }), 'preview', [], {
  page: { shows: ['ghost wants to merge', 'No description provided.', 'Reviewers No reviewers.', 'Assignees No one assigned.', 'Labels No labels.', 'Milestone No milestone.', 'No checks reported for this commit.'], hides: ['Timeline'] } });
row('SHOW-04', 'R-SHOW-2', 'the timeline: who did what, oldest first, with their words', shop({ timeline: [
  { by: 'bob', body: 'Looks fine', at: '2026-01-03T10:00:00Z' }, { by: 'cat', review: 'APPROVED', at: '2026-01-04T10:00:00Z' }, { by: 'dan', review: 'CHANGES_REQUESTED', body: 'Please test', at: '2026-01-05T10:00:00Z' },
  { by: 'eve', review: 'COMMENTED', body: 'Hm', at: '2026-01-06T10:00:00Z' }, { by: null, review: 'DISMISSED', at: '2026-01-07T10:00:00Z' }] }), 'preview', [], {
  page: { shows: ['Timeline bob commented 2026-01-03 10:00 Looks fine cat approved 2026-01-04 10:00 dan requested changes 2026-01-05 10:00 Please test eve reviewed 2026-01-06 10:00 Hm ghost left a review that was dismissed 2026-01-07 10:00'] } });
row('SHOW-05', 'R-SHOW-3', 'a hostile description is only text: no script, no foreign image', pr({ body: 'Hi <script>document.querySelector("main").textContent = "owned"</script> ![x](https://evil.example/t.png) [go](javascript:alert(1)) **bold**' }), 'preview', [], {
  page: { shows: ['Hi', 'bold', 'Reviewers'], hides: ['**bold**'], images: ['https://avatars.githubusercontent.com/ann?s=40', 'https://avatars.githubusercontent.com/ann?s=40'], links: { go: ABSENT } } });
row('SHOW-06', 'R-SHOW-4', 'reviewers by what they wait for, then name; the author is not one', pr({ requested: ['zed', { team: 'core' }, 'fay'], assignees: ['ann'], labels: ['bug', 'help'], milestone: 'v2',
  reviews: [{ by: 'cat', state: 'APPROVED' }, { by: 'bob', state: 'CHANGES_REQUESTED' }, { by: 'fay', state: 'APPROVED' }, { by: 'dan', state: 'COMMENTED' }, { by: 'eve', state: 'DISMISSED' }, { by: 'ann', state: 'COMMENTED' }] }, { scopes: ['repo'] }), 'preview', [], {
  page: { shows: [/Reviewers bob ✗ .*fay ● zed ● cat ✓ dan 💬 eve ○ Team names need the read:org scope/, 'A team ●', 'Assignees ann', 'Labels bughelp', 'Milestone v2'], hides: ['core'] } });
row('SHOW-14', 'R-SHOW-4', 'a reviewer asked again is awaited, whatever they said before', pr({ requested: ['cat'], reviews: [{ by: 'cat', state: 'APPROVED' }] }), 'preview', [], { page: { shows: ['Reviewers cat ● Assignees'] } });
row('SHOW-15', 'R-SHOW-4', 'the latest of a reviewer\'s verdicts counts', pr({ reviews: [{ by: 'cat', state: 'CHANGES_REQUESTED' }, { by: 'cat', state: 'APPROVED' }] }), 'preview', [], { page: { shows: ['Reviewers cat ✓ Assignees'] } });
row('SHOW-07', 'R-SHOW-4', 'a team is named when the sign-in may read teams', pr({ requested: [{ team: 'core' }] }, { scopes: ['repo', 'read:org'] }), 'preview', [], { page: { shows: ['acme/core ●'] } });
row('SHOW-11', 'R-SHOW-4', 'a sign-in that may not read teams after all loses only the name', { ...pr({ requested: [{ team: 'core' }] }), scopes: ['repo', 'read:org'] }, 'preview', [], { page: { shows: ['A team ●', 'Ready to merge'], hides: ['could not be loaded'] } });
row('SHOW-08', 'R-SHOW-5', 'more threads than are read is said', shop({ threads: Array.from({ length: 501 }, (_, i) => thread(`t${i}`)) }), 'preview', [], { page: { shows: ['Not everything was loaded:', 'only the first 500 were loaded', '500 threads are unresolved'] } });
row('SHOW-09', 'R-SHOW-5', 'every thread is read when they fit', shop({ threads: Array.from({ length: 101 }, (_, i) => thread(`t${i}`)) }), 'preview', [], { page: { shows: ['101 threads are unresolved'], hides: ['Not everything was loaded'] } });
row('SHOW-12', 'R-SHOW-5', 'a thread longer than is read is said', shop({ threads: [thread('c', { comments: Array.from({ length: 101 }, (_, i) => ({ by: 'bob', body: `c${i}` })) })] }), 'diff', [], { page: { shows: [/Not everything was loaded:.*src\/cart\.ts: only the first \d+ of 101 comments were read/] } });
row('SHOW-10', 'R-SHOW-6', 'checks, merge state and people that did not load are said, not shown as none', shop({ threads: [WHY] }), 'list', [fault('mergeStateStatus', 'refuse: scripted trouble'), ...PREVIEW], {
  page: { shows: ['Checks could not be loaded: ', 'which does not mean there are none', 'Merge state could not be loaded: ', 'scripted trouble', 'Reviewers, assignees, labels and milestone could not be loaded', '1 thread is unresolved'], hides: ['No reviewers.', 'No checks'], buttons: { 'Merge…': 'disabled' } } });

row('SHOW-13', 'R-TAB-3', 'nothing is sent from a review whose last load failed', shop({ threads: [WHY] }), 'diff', [fault('reviewThreads', 'refuse: scripted trouble', 1), ['click', 'Refresh'], onThread('Why', 'Resolve conversation')], { github: { writes: 0 }, window: said(/could not resolve the thread — refresh the review data before sending another change/) });

// ---- checks ----------------------------------------------------------------------------------
const check = (/** @type {string} */ name, state = 'SUCCESS', more = {}) => ({ name, state, ...more });
row('CHK-01', 'R-CHK-1', 'failing and pending checks are listed, the rest folded', shop({ checks: [check('build'), check('lint', 'FAILURE', { required: true, workflow: 'CI' }), check('e2e', 'RUNNING', { app: 'Bot' }), check('opt', 'SKIPPED'), check('cov', 'PENDING', { status: true, description: 'waiting' })] }), 'preview', [], {
  page: { shows: ['✗ 1 failing, 2 pending, 1 passed, 1 skipped', '✗ lint · CI Required Failed', '● e2e · Bot Pending', '● cov waiting Pending', '1 passed, 1 skipped'], hides: ['build', 'opt'] } });
row('CHK-02', 'R-CHK-1', 'all passed; opening the fold names them', shop({ checks: [check('build'), check('opt', 'NEUTRAL')] }), 'preview', [['click', '1 passed']], { page: { shows: ['✓ All 1 checks passed, 1 skipped', '✓ build Passed', 'opt'] } });
row('CHK-03', 'R-CHK-1', 'only pending', shop({ checks: [check('e2e', 'RUNNING')] }), 'preview', [], { page: { shows: ['● 0 failing, 1 pending, 0 passed'] } });
row('CHK-04', 'R-CHK-1', 'only skipped is not "passed"', shop({ checks: [check('opt', 'SKIPPED')] }), 'preview', [], { page: { shows: ['○ 1 skipped'], hides: ['checks passed'] } });
for (const [i, state] of ['TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].entries()) {
  row(`CHK-1${i}`, 'R-CHK-2', `a check that ended ${state} did not pass`, shop({ checks: [check('build'), check('odd', state)] }), 'preview', [], { page: { shows: [/ odd (Failed|Pending)/], hides: ['checks passed'] } });
}
for (const [i, state] of ['ERROR', 'FAILURE', 'EXPECTED'].entries()) {
  row(`CHK-2${i}`, 'R-CHK-2', `a commit status ${state} did not pass`, shop({ checks: [check('odd', state, { status: true })] }), 'preview', [], { page: { shows: [state === 'EXPECTED' ? 'odd Pending' : 'odd Failed'] } });
}
row('CHK-05', 'R-CHK-3', 'a failing check on a later page is found', shop({ checks: [...Array.from({ length: 150 }, (_, i) => check(`c${i}`)), check('last', 'FAILURE')] }), 'preview', [], { page: { shows: ['1 failing, 0 pending, 150 passed', 'last Failed'], hides: ['Only the first'] } });
row('CHK-23', 'R-CHK-3', 'three full pages of checks are all of them', shop({ checks: Array.from({ length: 300 }, (_, i) => check(`c${i}`)) }), 'preview', [], { page: { shows: ['All 300 checks passed'], hides: ['Only the first'] } });
row('CHK-06', 'R-CHK-3', 'more checks than are read never reads as all passed', shop({ checks: Array.from({ length: 301 }, (_, i) => check(`c${i}`)) }), 'preview', [], { page: { shows: ['? None of the 300 loaded checks is failing or pending', 'Only the first 300 of 301 checks were loaded.'], hides: ['All 300'] } });
row('CHK-07', 'R-CHK-4', 'Details opens the check in the browser', shop({ checks: [check('lint', 'FAILURE', { url: 'https://ci.example/run/1' })] }), 'preview', [['click', 'Details']], { window: { browser: ['https://ci.example/run/1'] } });
row('CHK-08', 'R-CHK-4', 'a check whose link is not https has none', shop({ checks: [check('lint', 'FAILURE', { url: 'http://ci.example/run/1' })] }), 'preview', [], { page: { shows: ['lint Failed'], links: { Details: ABSENT } } });

// ---- merging ---------------------------------------------------------------------------------
const refused = (/** @type {string} */ id, /** @type {string} */ name, /** @type {Record<string, any>} */ facts, /** @type {any[]} */ shows, /** @type {import('../harness/github').GitHubSpec} */ more = {}) => row(id, 'R-MRG-1', name, pr(facts, more), 'preview', [], { page: { shows, buttons: { 'Merge…': 'disabled' } } });
row('MRG-01', 'R-MRG-1', 'clean', shop(), 'preview', [], { page: { shows: ['✓ No conflicts with main. Ready to merge.'], buttons: { 'Merge…': 'enabled' }, choices: { 'Merge method': ['Create a merge commit', 'Squash and merge', 'Rebase and merge'] } } });
row('MRG-02', 'R-MRG-1', 'optional checks failing does not block', pr({ mergeStateStatus: 'UNSTABLE' }), 'preview', [], { page: { shows: ['No conflicts with main. Some checks that are not required are failing.'], buttons: { 'Merge…': 'enabled' } } });
refused('MRG-03', 'a draft', { isDraft: true, mergeStateStatus: 'DRAFT' }, ['This pull request is a draft.', 'Mark it ready for review on GitHub.']);
refused('MRG-04', 'conflicts', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }, ['✗ This branch has conflicts with main.', 'Resolve the conflicts first.']);
refused('MRG-05', 'GitHub does not know yet', { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }, ['? GitHub is still working out whether this can merge. Refresh in a moment.']);
refused('MRG-06', 'behind', { mergeStateStatus: 'BEHIND' }, ['This branch is behind main and must be updated first.']);
refused('MRG-07', 'blocked, with every reason', { mergeStateStatus: 'BLOCKED', reviewDecision: 'CHANGES_REQUESTED' }, ['Merging is blocked: Required check lint failed Required check e2e has not finished Changes were requested'], { checks: [check('e2e', 'RUNNING', { required: true }), check('lint', 'FAILURE', { required: true }), check('opt', 'FAILURE')] });
refused('MRG-62', 'checks that are not required are no reason', { mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, ['Merging is blocked: An approving review is required'], { checks: [check('opt', 'FAILURE')] });
refused('MRG-08', 'an approving review is required', { mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }, ['Merging is blocked: An approving review is required']);
refused('MRG-09', 'blocked for no reason GitHub gives', { mergeStateStatus: 'BLOCKED' }, ['Branch protection blocks the merge; GitHub does not say why here.']);
refused('MRG-10', 'a merge queue', { queue: true }, ['This branch uses a merge queue: merge on GitHub.']);
refused('MRG-11', 'no write access', {}, ['You need write access to merge.'], { permission: 'READ' });
refused('MRG-12', 'no method allowed', {}, ['This repository allows no merge method.'], { methods: [] });
row('MRG-13', 'R-MRG-2', 'only the methods the repository allows are offered', shop({ methods: ['SQUASH'] }), 'preview', [], { page: { shows: ['Merge commits are not allowed in this repository.', 'Rebase is not allowed in this repository.'], choices: { 'Merge method': ['Squash and merge'] } } });
for (const [i, [words, method]] of [['Create a merge commit', 'MERGE'], ['Squash and merge', 'SQUASH'], ['Rebase and merge', 'REBASE']].entries()) {
  row(`MRG-2${i}`, 'R-MRG-3', `${words}, after a confirmation`, shop(), 'preview', [['choose', words], ['answers', [words]], ['click', 'Merge…']], {
    github: { state: 'MERGED', merged: method, writes: 1 }, page: { shows: ['Merged into main as abcdef1.', '✓ Merged.'], buttons: { 'Merge…': ABSENT } },
    window: { messages: someItem(matches(new RegExp(`^modal: ${words} PR #7 into main\\?.*cannot be undone.*\\[${words}\\]`))) } });
}
row('MRG-15', 'R-MRG-4', 'GitHub refuses: its words, and the state it has now', shop(), 'preview', [['github', { pr: { mergeStateStatus: 'BLOCKED' } }], ['answers', ['Create a merge commit']], ['click', 'Merge…']], { github: { state: 'OPEN' }, page: { shows: ['GitHub refused the merge:', 'Pull request is not mergeable', 'Merging is blocked:'] }, window: said(/^error: .*GitHub refused the merge/) });
row('MRG-16', 'R-MRG-4', 'a push since the review is never merged', shop(), 'preview', [['github', { push: true }], ['answers', ['Create a merge commit']], ['click', 'Merge…']], { github: { state: 'OPEN', merged: null }, page: { shows: ['GitHub refused the merge:', 'Head branch was modified'] } });
row('MRG-17', 'R-MRG-5', 'a lost answer is not called a refusal, and is not sent twice', shop(), 'preview', [fault('mergePullRequest', 'lost'), ['answers', ['Create a merge commit']], ['click', 'Merge…']], { github: { state: 'MERGED', writes: 1 }, page: { shows: ['Merge outcome unknown:', '✓ Merged.'] } });
row('MRG-18', 'R-MRG-4', 'the pull request changed while confirming', shop(), 'preview', [['think'], ['click', 'Merge…'], ['github', { pr: { mergeStateStatus: 'BEHIND' } }], ['click', 'Refresh'], ['answers', ['Create a merge commit']]], { github: { writes: 0 }, page: { shows: ['Not merged: the pull request changed while you were confirming.'] } });
row('MRG-19', 'R-MRG-3', 'while it merges nothing else can be sent', shop(), 'preview', [fault('mergePullRequest', 'hold'), ['answers', ['Create a merge commit']], ['click', 'Merge…']], { page: { shows: ['Merging…'], buttons: { 'Merge…': 'disabled', Comment: 'disabled', Approve: 'disabled' } } });

for (const [i, how] of ['http 502', 'garbage', 'drop'].entries()) {
  row(`MRG-3${i}`, 'R-MRG-5', `a merge answered with "${how}" is unknown, never refused`, shop(), 'preview', [fault('mergePullRequest', how), ['answers', ['Squash and merge']], ['choose', 'Squash and merge'], ['click', 'Merge…']], { page: { shows: ['Merge outcome unknown:', 'Ready to merge'], hides: ['GitHub refused'], buttons: { 'Merge…': 'enabled' } } });
}
for (const [i, how] of ['http 403', 'http 401', 'rate-limit'].entries()) {
  row(`MRG-4${i}`, 'R-MRG-4', `a merge answered with "${how}" was refused`, shop(), 'preview', [fault('mergePullRequest', how), ['answers', ['Create a merge commit']], ['click', 'Merge…']], { github: { state: 'OPEN' }, page: { shows: ['GitHub refused the merge:'], hides: ['unknown'] } });
}
for (const [i, [permission, can]] of [['ADMIN', 'enabled'], ['MAINTAIN', 'enabled'], ['TRIAGE', 'disabled'], [null, 'disabled']].entries()) {
  row(`MRG-5${i}`, 'R-MRG-1', `permission ${permission}`, shop({ permission: /** @type {string|null} */ (permission) }), 'preview', [], { page: { buttons: { 'Merge…': can } } });
}
row('MRG-60', 'R-MRG-1', 'a merged pull request says so even when the merge state did not load', pr({ state: 'MERGED' }), 'list', [fault('mergeStateStatus', 'refuse: scripted trouble'), ...PREVIEW], { page: { shows: ['✓ Merged.'], hides: ['Merge state could not be loaded'], buttons: { 'Merge…': ABSENT } } });
row('MRG-61', 'R-MRG-1', 'the reason for a block is unknown when the checks were not all read', pr({ mergeStateStatus: 'BLOCKED' }, { checks: Array.from({ length: 301 }, (_, i) => check(`c${i}`)) }), 'preview', [], { page: { shows: ['The required checks could not all be read'] } });

// ---- finishing the review --------------------------------------------------------------------
const GATE = ['Before you approve:', '1 needs attention and is not reviewed: gone src/gone.ts', '1 thread is unresolved', '0 of 1 looked at'];
row('SUB-01', 'R-SUB-1', 'with no summary only a clean approve can be sent', docs(), 'preview', [], { page: { buttons: { 'Request Changes': 'disabled', Approve: 'enabled', Comment: 'disabled' }, shows: ['Request Changes needs a summary.', 'Comment needs a summary or a pending comment.'], hides: ['Before you approve'] } });
row('SUB-02', 'R-SUB-1', 'a summary allows every verdict', docs(), 'preview', [['type', 'Nice']], { page: { buttons: { 'Request Changes': 'enabled', Approve: 'enabled', Comment: 'enabled' }, hides: ['needs a summary'] } });
row('SUB-03', 'R-SUB-1', 'blanks are no summary', docs(), 'preview', [['type', ' \n ']], { page: { buttons: { 'Request Changes': 'disabled', Comment: 'disabled' } } });
row('SUB-04', 'R-SUB-1', 'one\'s own pull request can only be commented on', { repo: DOCS, github: { pr: { author: 'rev' } } }, 'preview', [['type', 'Note']], { page: { buttons: { 'Request Changes': 'disabled', Approve: 'disabled', Comment: 'enabled' }, shows: ['GitHub does not let you approve or request changes on your own pull request.'] } });
row('SUB-05', 'R-SUB-2', 'what is still open stands in front of Approve', shop({ threads: [WHY, thread('done', { resolved: true })] }), 'preview', [], { page: { shows: GATE, buttons: { Approve: 'disabled' } } });
for (const [i, [name, open, counts]] of /** @type {Array<[string, any, boolean]>} */ ([['outdated', thread('Old', { outdated: true, originalLine: 9, code: 'x' }), true], ['on a whole file', { path: CART, comments: [{ by: 'bob', body: 'All' }] }, true],
  ['on the base side', thread('Was', { side: 'LEFT' }), true], ['resolved and outdated', thread('Old', { outdated: true, resolved: true, originalLine: 9, code: 'x' }), false], ['only one\'s own draft', pendingOn3('Mine')[0], false],
  ['posted, with one\'s own pending reply', thread('Why', { comments: [{ by: 'bob', body: 'Why' }, { body: 'Well', pending: true }] }), true]]).entries()) {
  row(`SUB-3${i}`, 'R-SUB-2', `an unresolved thread ${name} ${counts ? 'holds' : 'does not hold'} Approve`, { repo: SHOP, github: { threads: [open] } }, 'preview', [tick('gone')], { page: { ...(counts ? { shows: ['1 thread is unresolved'] } : { hides: ['Before you approve'] }), buttons: { Approve: counts ? 'disabled' : 'enabled' } } });
}
row('SUB-06', 'R-SUB-2', '"Approve anyway" lets it through', shop({ threads: [WHY] }), 'preview', [['click', 'Approve anyway'], ['click', 'Approve']], { github: { reviews: [review('APPROVED')], writes: 1 } });
row('SUB-07', 'R-SUB-2', 'looking at the change and resolving the thread clears it', shop({ threads: [WHY] }), 'diff', [tick('gone'), onThread('Why', 'Resolve conversation')], { page: { hides: ['Before you approve'], buttons: { Approve: 'enabled' } } });
row('SUB-08', 'R-SUB-2', 'the change it names is one click away', shop(), 'preview', [['click', 'gone']], { window: { selected: ['gone'] } });
for (const [i, [button, state, did]] of [['Comment', 'COMMENTED', 'commented'], ['Request Changes', 'CHANGES_REQUESTED', 'requested changes'], ['Approve', 'APPROVED', 'approved']].entries()) {
  row(`SUB-1${i}`, 'R-SUB-3', `${button} sends the summary once and clears it`, docs(), 'preview', [['type', 'Nice work'], ['click', button]], {
    github: { reviews: [review(state, 'Nice work')], pending: null, writes: 1 }, window: said(`info: Review submitted: you ${did} on PR #7`), page: { boxes: [''], shows: [`rev ${did === 'commented' ? 'reviewed' : did} 2026-01-02 03:04 Nice work`] } });
}
row('SUB-13', 'R-SUB-3', 'pending comments go with the review, and need no summary', shop({ threads: pendingOn3('First', 'Second') }), 'diff', [['click', 'Submit Review']], { github: { reviews: [review('COMMENTED')], pending: null, threads: [{ comments: ['rev: First'] }, { comments: ['rev: Second'] }] }, window: { status: [matches(/looked at/)] } });
row('SUB-41', 'R-SUB-4', 'a pending review that could not be sent keeps its comments pending', shop({ threads: pendingOn3('First') }), 'diff', [fault('submitPullRequestReview', 'refuse: scripted trouble'), ['type', 'All'], ['click', 'Submit Review']], { github: { reviews: [], pending: { comments: 1 } }, page: { boxes: ['All'], shows: ['was not submitted'], buttons: { 'Submit Review': 'enabled' } }, threads: [{ label: 'Pending' }] });
row('SUB-15', 'R-SUB-4', 'a lost answer is not sent again', docs(), 'preview', [fault('addPullRequestReview', 'lost'), ['type', 'Nice work'], ['click', 'Comment']], { github: { reviews: [review('COMMENTED', 'Nice work')], writes: 1 }, page: { shows: ['The review was not submitted: GitHub could not be reached'], boxes: ['Nice work'] } });
row('SUB-16', 'R-SUB-3', 'while it is sent nothing else can be', docs(), 'preview', [fault('addPullRequestReview', 'hold'), ['type', 'Nice work'], ['click', 'Comment']], { page: { shows: ['Submitting your review…'], buttons: { Comment: 'disabled', Approve: 'disabled', 'Request Changes': 'disabled', 'Merge…': 'disabled' } } });
row('SUB-18', 'R-SUB-5', 'the summary outlives a refresh', docs(), 'preview', [['type', 'Half a thought'], ['github', { pr: { title: 'New title' } }], ['click', 'Refresh']], { page: { shows: ['New title'], boxes: ['Half a thought'] } });
row('SUB-20', 'R-SUB-6', 'the pending review lists its comments, and the status bar counts them', shop({ threads: [...pendingOn3('First line\nmore'), { path: 'docs/cart.md', comments: [{ body: 'Whole file', pending: true }] }] }), 'preview', [], {
  page: { shows: ['Your pending review has 2 comments:', 'src/cart.ts:3 First line', 'docs/cart.md · file comment Whole file'], hides: ['more'], buttons: { 'Submit Review': 'enabled', 'Cancel review': 'enabled', Comment: ABSENT } }, window: { status: someItem('✎ 2 pending · Submit review…') } });
row('SUB-26', 'R-SUB-6', 'a long first line is cut at 120 characters', shop({ threads: pendingOn3('x'.repeat(121)) }), 'preview', [], { page: { shows: [`${'x'.repeat(119)}…`], hides: ['x'.repeat(120)] } });
row('SUB-27', 'R-SUB-6', 'a first line of 120 characters is whole', shop({ threads: pendingOn3('x'.repeat(120)) }), 'preview', [], { page: { shows: ['x'.repeat(120)] } });
row('SUB-21', 'R-SUB-6', 'a pending comment in the list opens its line', shop({ threads: pendingOn3('First') }), 'preview', [['click', 'First']], { window: { editor: { path: CART, side: 'RIGHT', line: 3 } } });
row('SUB-22', 'R-SUB-7', 'Cancel review deletes the pending comments after asking', shop({ threads: [WHY, ...pendingOn3('First')] }), 'diff', [['answers', ['Cancel review']], ['click', 'Cancel review']], {
  github: { pending: null, reviews: [], threads: [{ comments: ['bob: Why 0.9?'] }] }, window: { messages: someItem(matches(/^modal: Cancel your pending review on PR #7\? — Its 1 comment will be deleted from GitHub/)) }, threads: [{ comments: [{ body: 'Why 0.9?' }] }], page: { buttons: { 'Cancel review': ABSENT } } });
row('SUB-23', 'R-SUB-7', 'closing the question keeps them', shop({ threads: pendingOn3('First') }), 'preview', [['click', 'Cancel review']], { github: { pending: { comments: 1 }, writes: 0 } });
row('SUB-24', 'R-SUB-7', 'a refused cancel says so', shop({ threads: pendingOn3('First') }), 'preview', [fault('deletePullRequestReview', 'refuse: scripted trouble'), ['answers', ['Cancel review']], ['click', 'Cancel review']], { github: { pending: { comments: 1 } }, page: { shows: [/The pending review was not cancelled: .*scripted trouble/] } });
row('SUB-25', 'R-SUB-6', '"Submit review…" opens the tab in front', shop({}, { 'impactTree.openPullRequestTab': false }), 'preview', [['palette', 'Submit review…']], { window: { tabs: ['Pull Request #7'], focused: true } });

// ---- comments on the diff --------------------------------------------------------------------
row('CMT-01', 'R-CMT-1', 'comments start only on the lines GitHub\'s diff shows', shop(), 'diff', [], { [`commentable ${CART}`]: ['1-6', '23-27'], [`commentable ${CART}@base`]: ['1-6', '23-27'] });
row('CMT-02', 'R-CMT-1', 'a deleted file takes comments on its old lines only', shop(), 'preview', [['clickRow', 'gone.ts']], { 'commentable src/gone.ts@base': ['1-3'], 'commentable src/gone.ts': [] });
row('CMT-03', 'R-CMT-1', 'a renamed file takes comments under its new name', shop(), 'preview', [['clickRow', 'cart.md'], ['openBox', { path: 'docs/cart.md', from: 5 }], send('Comment now', 'Better')], { github: { threads: [{ path: 'docs/cart.md', line: 5, comments: ['rev: Better'] }] } });
row('CMT-04', 'R-CMT-1', 'none while it is not known whether a review is pending', shop(), 'list', [fault('reviewThreads', 'hold'), ...PREVIEW, ['clickRow', 'cart.ts']], { [`commentable ${CART}`]: [] });
row('CMT-05', 'R-CMT-1', 'a local review writes nothing to GitHub', shop(), 'list', [['git', ['commit', '--allow-empty', '-qm', 'mine']], ['clickRow', 'Branch vs base']], { github: { writes: 0 }, window: { tabs: [] } });
row('CMT-10', 'R-CMT-2', 'Start review keeps the comment pending', shop(), 'diff', [box(3), send('Start review', 'Why?')], {
  github: { pending: { commit: '{head}', comments: 1 }, reviews: [], threads: [{ path: CART, side: 'RIGHT', line: 3, startLine: null, comments: ['rev (pending): Why?'] }] },
  threads: [{ path: CART, side: 'RIGHT', lines: '3', label: 'Pending', reply: [], comments: [{ by: 'rev', body: 'Why?', actions: unordered(['Edit', 'Delete pending comment']) }] }], box: '', tree: { 'cart.ts': matches(/✎ 1/) } });
row('CMT-11', 'R-CMT-2', 'Comment now posts it at once', shop(), 'diff', [box(3), send('Comment now', 'Why?')], { github: { pending: null, reviews: [review('COMMENTED')], threads: [{ line: 3, comments: ['rev: Why?'] }] }, threads: [{ label: 'Unresolved', reply: ['Reply'], actions: ['Resolve conversation'] }], tree: { 'cart.ts': matches(/💬 1/) } });
row('CMT-13', 'R-CMT-2', 'several lines', shop(), 'diff', [box(2, 4), send('Comment now', 'All this')], { github: { threads: [{ startLine: 2, line: 4 }] }, threads: [{ lines: '2-4' }] });
row('CMT-14', 'R-CMT-2', 'the base side', shop(), 'diff', [box(3, 3, { side: 'LEFT' }), send('Comment now', 'It was fine')], { github: { threads: [{ path: CART, side: 'LEFT', line: 3 }] }, threads: [{ side: 'LEFT', lines: '3' }] });
row('CMT-26', 'R-CMT-2', 'several lines of the base side stay on it', shop(), 'diff', [box(2, 4, { side: 'LEFT' }), send('Comment now', 'It was fine')], { github: { threads: [{ side: 'LEFT', startSide: 'LEFT', startLine: 2, line: 4 }] }, threads: [{ side: 'LEFT', lines: '2-4' }] });
row('CMT-27', 'R-CMT-2', 'several lines joining a pending review', shop({ threads: pendingOn3('First') }), 'diff', [box(24, 26), ['then', { at: 'the box only joins the review', threads: someItem({ lines: '24-26', comments: [], reply: ['Add review comment'] }) }], send('Add review comment', 'These')], { github: { pending: { comments: 2 }, threads: [{}, { side: 'RIGHT', startSide: 'RIGHT', startLine: 24, line: 26 }] } });
row('CMT-15', 'R-CMT-3', 'lines of two hunks are refused before GitHub is asked', shop(), 'diff', [box(5, 24), send('Comment now', 'Both')], { github: { writes: 0 }, box: 'Both', window: said(/^error: .*lines 5–24 of src\/cart\.ts are not all in one hunk.*Your text is still in the comment box\./) });
row('CMT-16', 'R-CMT-3', 'an empty comment is not sent', shop(), 'diff', [box(3), send('Comment now', '  ')], { github: { writes: 0 }, window: said('warning: Impact Tree: write the comment first.') });
for (const [id, title] of [['CMT-17', 'Start review'], ['CMT-18', 'Comment now']]) {
  row(id, 'R-CMT-4', `${title} that GitHub refuses leaves no empty review behind and keeps the text`, shop(), 'diff', [fault('addPullRequestReviewThread', 'refuse: scripted trouble'), box(3), send(title, 'Why?')], {
    github: { pending: null, reviews: [], threads: [] }, box: 'Why?', window: said(new RegExp(`^error: Impact Tree: could not .*src/cart\\.ts line 3 — .*scripted trouble.*${lacksText}`)) });
}
row('CMT-19', 'R-CMT-4', 'a comment that cannot be published is taken back whole', shop(), 'diff', [fault('submitPullRequestReview', 'refuse: scripted trouble'), box(3), send('Comment now', 'Why?')], { github: { pending: null, reviews: [], threads: [] }, box: 'Why?' });
row('CMT-20', 'R-CMT-4', 'a review started elsewhere since is not mixed up', shop(), 'diff', [['github', { thread: pendingOn3('From the web')[0] }], box(3), send('Start review', 'Why?')], { github: { pending: { comments: 1 }, threads: [{ comments: ['rev (pending): From the web'] }] }, box: 'Why?', window: said(/one pending review/) });
row('CMT-21', 'R-CMT-1', 'a checkout with unsaved edits takes no comment', shop(), 'checkoutDiff', [['edit', { path: CART, text: 'x\n' }]], { [`commentable ${CART}`]: [] });
row('CMT-28', 'R-CMT-1', 'nor does one with saved changes that are not committed: its diff is not GitHub\'s', shop(), 'checkoutDiff', [['git', ['checkout', '-q', 'HEAD~1', '--', 'src/price.ts']], ['palette', 'Refresh']], { [`commentable ${CART}`]: [], tree: { 'price.ts': ABSENT } });
row('CMT-22', 'R-CMT-2', 'a comment from a checkout lands on the head', shop(), 'checkoutDiff', [box(3), send('Start review', 'Why?')], { github: { pending: { commit: '{head}', comments: 1 }, threads: [{ path: CART, side: 'RIGHT', line: 3 }] } });

row('CMT-24', 'R-CMT-3', 'a comment on a checkout edited since the box opened is not sent', shop(), 'checkoutDiff', [box(3), ['edit', { path: CART, text: 'x\n' }], send('Comment now', 'Why?')], { github: { writes: 0 }, box: 'Why?', window: said(/^error: .*unsaved changes/) });
row('CMT-25', 'R-CMT-4', 'a comment that was posted is not offered again when the reload fails', shop({ threads: [WHY] }), 'diff', [fault('reviewThreads', 'refuse: scripted trouble'), send('Reply', 'Marketing', 'Why')], { github: { writes: 1, threads: [{ comments: ['bob: Why 0.9?', 'rev: Marketing'] }] }, box: '', page: { shows: ['scripted trouble'] } });

// ---- threads ---------------------------------------------------------------------------------
row('THR-01', 'R-THR-1', 'each thread is drawn on its lines with its state', shop({ threads: [WHY, thread('Fixed', { line: 26, resolved: true }), thread('Old side', { side: 'LEFT', line: 26 }), thread('Range', { startLine: 1, line: 2 })] }), 'diff', [], {
  threads: unordered([{ lines: '3', side: 'RIGHT', label: 'Unresolved', open: true, actions: ['Resolve conversation'], comments: [{ by: 'bob', body: 'Why 0.9?', actions: [], safe: true }] }, { lines: '26', side: 'RIGHT', label: 'Resolved', open: false, actions: ['Unresolve conversation'] }, { lines: '26', side: 'LEFT' }, { lines: '1-2' }]), tree: { 'cart.ts': matches(/💬 3/) } });
row('THR-02', 'R-THR-1', 'threads with no line in this diff are counted, not drawn on a wrong line', shop({ threads: [thread('Old', { outdated: true, originalLine: 9, code: 'x' }), { path: CART, comments: [{ by: 'bob', body: 'Whole file' }] }, { path: 'src/price.ts', line: 2, comments: [{ by: 'bob', body: 'Other file' }] }] }), 'diff', [], { threads: [], tree: { 'cart.ts': matches(/💬 2/), 'price.ts': matches(/💬 1/) } });
row('THR-03', 'R-THR-2', 'a reply is posted', shop({ threads: [WHY] }), 'diff', [send('Reply', 'Marketing', 'Why')], { github: { pending: null, threads: [{ comments: ['bob: Why 0.9?', 'rev: Marketing'] }] }, threads: [{ comments: [{ by: 'bob' }, { by: 'rev', body: 'Marketing', actions: ['Edit'] }] }] });
row('THR-04', 'R-THR-2', 'with a review pending a reply joins it', shop({ threads: [WHY, ...pendingOn3('First')] }), 'diff', [send('Add to review', 'Marketing', 'Why')], { github: { pending: { comments: 2 }, threads: [{ comments: ['bob: Why 0.9?', 'rev (pending): Marketing'] }, {}] } });
row('THR-05', 'R-THR-2', 'a refused reply keeps its text', shop({ threads: [WHY] }), 'diff', [fault('addPullRequestReviewThreadReply', 'refuse: scripted trouble'), send('Reply', 'Marketing', 'Why')], { github: { threads: [{ comments: ['bob: Why 0.9?'] }] }, box: 'Marketing', window: said(new RegExp(`could not post this reply.*scripted trouble.*${lacksText}`)) });
row('THR-06', 'R-THR-2', 'where one may not reply or resolve, it is not offered', shop({ threads: [{ ...WHY, readOnly: true }] }), 'diff', [], { threads: [{ actions: [], reply: [] }] });
const MIXED = thread('Why', { comments: [{ by: 'bob', body: 'Why' }, { body: 'Well', pending: true }] });
row('THR-21', 'R-THR-1', 'one\'s own pending reply does not make a posted thread a draft', shop({ threads: [MIXED] }), 'diff', [], { threads: [{ label: 'Unresolved', reply: ['Add to review'], actions: ['Resolve conversation'], comments: [{ actions: [] }, { actions: unordered(['Edit', 'Delete pending comment']) }] }], tree: { 'cart.ts': matches(/💬 1 .*✎ 1/) } });
row('THR-22', 'R-THR-1', 'a resolved thread with a pending reply is resolved', shop({ threads: [{ ...MIXED, resolved: true }] }), 'diff', [], { threads: [{ label: 'Resolved', actions: ['Unresolve conversation'] }], tree: { 'cart.ts': '[ ] ✎ 1 · 0/2' } });
row('THR-25', 'R-THR-2', 'an empty reply is not sent', shop({ threads: [WHY] }), 'diff', [send('Reply', ' ', 'Why')], { github: { writes: 0 }, window: said('warning: Impact Tree: write the comment first.') });
row('THR-26', 'R-THR-2', 'a resolved thread can still be answered', shop({ threads: [{ ...WHY, resolved: true }] }), 'diff', [send('Reply', 'Still', 'Why')], { github: { threads: [{ resolved: true, comments: ['bob: Why 0.9?', 'rev: Still'] }] } });
row('THR-10', 'R-THR-4', 'Delete removes only that pending comment', shop({ threads: pendingOn3('First', 'Second') }), 'diff', [onComment('First', 'Delete pending comment')], { github: { pending: { comments: 1 }, threads: [{ comments: ['rev (pending): Second'] }] }, threads: [{ comments: [{ body: 'Second' }] }] });
row('THR-11', 'R-THR-4', 'a refused delete says so', shop({ threads: pendingOn3('First') }), 'diff', [fault('deletePullRequestReviewComment', 'refuse: scripted trouble'), onComment('First', 'Delete pending comment')], { github: { pending: { comments: 1 } }, window: said(/^error: Impact Tree: could not delete the pending comment — .*scripted trouble/) });
const MINE = thread('Mine', { comments: [{ body: 'Mine' }] });
row('THR-15', 'R-THR-5', 'an empty edit is not saved', shop({ threads: [MINE] }), 'diff', [onComment('Mine', 'Edit'), onComment('Mine', 'Save', ' ')], { github: { writes: 0 }, window: said('warning: Impact Tree: write the comment first.') });
row('THR-18', 'R-THR-5', 'what GitHub locks is not offered for editing', shop({ threads: [thread('Mine', { comments: [{ body: 'Mine', locked: true }] })] }), 'diff', [], { threads: [{ comments: [{ actions: [] }] }] });
row('THR-19', 'R-THR-6', 'a thread deleted on GitHub leaves the diff', shop({ threads: pendingOn3('First') }), 'diff', [['answers', ['Cancel review']], ['click', 'Cancel review']], { threads: [], tree: { 'cart.ts': '[ ] 0/2' } });
row('THR-20', 'R-THR-1', 'a comment by a deleted account', shop({ threads: [thread('Hi', { comments: [{ by: null, body: 'Hi' }] })] }), 'diff', [], { threads: [{ comments: [{ by: 'ghost', actions: [] }] }] });

// ---- suggested changes -----------------------------------------------------------------------
const TOTAL = '  return items.reduce((a, b) => a + price(b) * 0.9, 0);';
row('SUG-01', 'R-SUG-1', 'Suggest change opens the line\'s text to edit and sends it as a suggestion', shop(), 'diff', [['select', { path: CART, from: 3, to: 3 }], ['editorAction', 'Suggest change'], onComment('```suggestion', 'Comment now', suggestion('  return 0;'))], { github: { threads: [{ line: 3, startLine: null, comments: [`rev: ${suggestion('  return 0;')}`] }] } });
row('SUG-02', 'R-SUG-1', 'the draft holds the selected lines; nothing is sent yet', shop(), 'diff', [['select', { path: CART, from: 3, to: 3, whole: true }], ['editorAction', 'Suggest change']], { github: { writes: 0 }, threads: [{ lines: '3', comments: [{ body: suggestion(TOTAL), editing: true, actions: unordered(['Start review', 'Comment now', 'Cancel']) }] }] });
row('SUG-03', 'R-SUG-1', 'Cancel drops the draft', shop(), 'diff', [['select', { path: CART, from: 3, to: 3 }], ['editorAction', 'Suggest change'], onComment('```suggestion', 'Cancel')], { github: { writes: 0 }, threads: [] });
row('SUG-04', 'R-SUG-1', 'lines outside the diff cannot be suggested on', shop(), 'diff', [['select', { path: CART, from: 14, to: 14 }], ['editorAction', 'Suggest change']], { threads: [], window: said(/^warning: .*line 14 of src\/cart\.ts is not in one hunk/) });
row('SUG-05', 'R-SUG-1', 'the base side cannot be suggested on', shop(), 'diff', [['select', { path: CART, side: 'LEFT', from: 3, to: 3 }]], { editorActions: [] });
row('SUG-06', 'R-SUG-1', 'a comment box turns into a suggestion on its lines', shop(), 'diff', [box(3), onThread('', 'Suggest change')], { github: { writes: 0 }, threads: [{ lines: '3', comments: [{ body: suggestion(TOTAL), editing: true }] }] });
row('SUG-07', 'R-SUG-1', 'with a review pending a suggestion joins it', shop({ threads: pendingOn3('First') }), 'diff', [['select', { path: CART, from: 26, to: 26 }], ['editorAction', 'Suggest change'], ['then', { at: 'the draft joins it or is dropped', threads: someItem({ comments: [{ editing: true, actions: unordered(['Add review comment', 'Cancel']) }] }) }], onComment('```suggestion', 'Add review comment', suggestion('x'))], { github: { pending: { comments: 2 }, reviews: [], threads: [{}, { line: 26, comments: [`rev (pending): ${suggestion('x')}`] }] } });
row('SUG-08', 'R-SUG-1', 'a line that is itself a fence stays inside the suggestion', { repo: ODD }, 'preview', [['clickRow', 'a.md'], ['select', { path: 'a.md', from: 1, to: 1 }], ['editorAction', 'Suggest change']], { threads: [{ comments: [{ body: '````suggestion\n```js\n````' }] }] });
const suggested = (/** @type {string} */ body, more = {}, comment = {}) => shop({ threads: [thread(body, { ...more, comments: [{ by: 'bob', body, ...comment }] })] });
const apply = onComment('```sug', 'Apply suggestion');
const cartWith = (/** @type {number} */ from, /** @type {number} */ to, /** @type {string[]} */ ...lines) => { const l = HEAD.cart.split('\n'); l.splice(from - 1, to - from + 1, ...lines); return l.join('\n'); };
row('SUG-10', 'R-SUG-2', 'Apply replaces the line in the checkout, unsaved', suggested(suggestion('  return 1;')), 'checkoutDiff', [apply], { [`document ${CART}`]: { text: cartWith(3, 3, '  return 1;'), unsaved: true }, [`onDisk ${CART}`]: HEAD.cart, window: { ...said('info: Impact Tree: Suggestion applied to src/cart.ts line 3; save to keep it.'), editor: { path: CART, line: 3 } }, github: { writes: 0 } });
row('SUG-11', 'R-SUG-2', 'several lines by more', suggested(suggestion('a\nb\nc'), { startLine: 2 }), 'checkoutDiff', [apply], { [`document ${CART}`]: { text: cartWith(2, 3, 'a', 'b', 'c') } });
row('SUG-12', 'R-SUG-2', 'an empty suggestion deletes the lines', suggested(EMPTY_SUGGESTION), 'checkoutDiff', [apply], { [`document ${CART}`]: { text: cartWith(3, 3) } });
row('SUG-13', 'R-SUG-2', 'the file keeps its Windows line breaks', { repo: ODD, github: { threads: [{ path: 'src/w.ts', line: 2, comments: [{ by: 'bob', body: suggestion('x\ny') }] }] } }, 'checkout', [['clickRow', 'w.ts'], apply], { 'document src/w.ts': { text: 'const a = 1;\r\nx\r\ny\r\n' } });
const notApplied = (/** @type {string} */ id, /** @type {string} */ name, /** @type {any} */ given, /** @type {any} */ from, /** @type {any[]} */ steps, /** @type {RegExp} */ why, text = HEAD.cart) => row(id, 'R-SUG-3', name, given, from, [...steps, apply], { [`document ${CART}`]: { text }, window: said(why) });
notApplied('SUG-20', 'a preview has no files to change', suggested(suggestion('x')), 'diff', [], /Check out the pull request to apply a suggestion/);
notApplied('SUG-21', 'two suggestions in one comment', suggested(`${suggestion('x')}\n${suggestion('y')}`), 'checkoutDiff', [], /has 2 suggestions; apply them on GitHub/);
notApplied('SUG-22', 'one\'s own edit of the line is never overwritten', suggested(suggestion('x')), 'checkoutDiff', [['edit', { path: CART, text: cartWith(3, 3, '  mine') }]], /Line 3 of src\/cart\.ts changed since the suggestion was written/, cartWith(3, 3, '  mine'));
notApplied('SUG-23', 'the line changed in a later commit', suggested(suggestion('x'), {}, { on: 'base' }), 'checkoutDiff', [], /Line 3 of src\/cart\.ts changed since the suggestion was written/);
row('SUG-24', 'R-SUG-3', 'a checkout moved to another commit shows no suggestion to apply', suggested(suggestion('x')), 'checkoutDiff', [['git', ['checkout', '-q', '--detach', 'HEAD~1']], ['then', { at: 'CMT-23 it takes no comment', [`commentable ${CART}`]: [] }], ['click', 'Refresh']], { threads: [] });
row('SUG-25', 'R-SUG-2', 'an edit elsewhere in the file is kept', suggested(suggestion('  return 1;')), 'checkoutDiff', [['edit', { path: CART, text: cartWith(26, 26, '  mine') }], apply], { [`document ${CART}`]: { text: cartWith(26, 26, '  mine').replace(TOTAL, '  return 1;') } });
const moved = (/** @type {number} */ line, /** @type {number} */ originalLine, body = suggestion('B')) => ({ repo: ODD, github: { threads: [{ path: 'm.md', line, originalLine, comments: [{ by: 'bob', body, on: 'base' }] }] } });
row('SUG-27', 'R-SUG-2', 'a suggestion whose line only moved is applied where it is now', moved(3, 2), 'checkout', [['clickRow', 'm.md'], apply], { 'document m.md': { text: 'new\na\nB\ny\n', unsaved: true } });
row('SUG-28', 'R-SUG-3', 'one whose line moved and changed is not', moved(4, 3), 'checkout', [['clickRow', 'm.md'], apply], { 'document m.md': { text: 'new\na\nb\ny\n' }, window: said(/Line 4 of m\.md changed since the suggestion was written/) });
row('SUG-29', 'R-SUG-3', 'a suggestion on the base side is not applied', suggested(suggestion('x'), { side: 'LEFT' }), 'checkoutDiff', [apply], { [`document ${CART}`]: { text: HEAD.cart }, window: said(/no longer in the diff/) });
row('SUG-30', 'R-SUG-3', 'one\'s own pending suggestion is not offered to apply', shop({ threads: pendingOn3(suggestion('x')) }), 'checkoutDiff', [], { threads: [{ comments: [{ actions: unordered(['Edit', 'Delete pending comment']) }] }] });
row('SUG-26', 'R-SUG-3', 'it is offered only on a comment that has one', shop({ threads: [thread('Use ```suggestion blocks'), thread(`\`\`\`\`md\n${suggestion('x')}\n\`\`\`\``, { line: 26 })] }), 'checkoutDiff', [], { threads: [{ comments: [{ actions: [] }] }, { comments: [{ actions: [] }] }] });

// ---- commenting on a caller ------------------------------------------------------------------
row('CAL-01', 'R-CAL-1', 'a call the diff does not show is commented on the change, naming the caller', shop(), 'checkout', [['rowAction', { row: 'checkout', title: 'Comment on this call' }], send('Comment now', 'This breaks')], {
  github: { threads: [{ path: CART, line: 2, comments: [`rev: This breaks\n\n---\n**Caller outside this PR's diff:** \`checkout\` in \`src/checkout.ts\`, line 3: not changed by this PR.\nhttps://github.com/acme/shop/blob/{head}/src/checkout.ts#L3`] }] } });
row('CAL-02', 'R-CAL-1', 'the caller can be left out', shop(), 'checkout', [['rowAction', { row: 'checkout', title: 'Comment on this call' }], ['then', { at: 'CAL-03 the draft says whom it is about', threads: [{ path: CART, label: matches(/^About caller checkout \(src\/checkout\.ts:3\)/), actions: someItem('Remove caller context') }], github: { writes: 0 } }], onThread('', 'Remove caller context'), send('Comment now', 'This breaks')], { github: { threads: [{ path: CART, line: 2, comments: ['rev: This breaks'] }] } });
row('CAL-04', 'R-CAL-1', 'a call the diff shows is commented on its own line, with nothing added', shop(), 'checkout', [['rowAction', { row: 'price > total', title: 'Comment on this call' }], send('Comment now', 'This rounds twice')], { github: { threads: [{ path: CART, line: 3, comments: ['rev: This rounds twice'] }] } });

// ---- Viewed on GitHub ------------------------------------------------------------------------
row('VWD-05', 'R-VWD-2', 'a file viewed on GitHub is ticked here, and not written back', shop({ viewed: { [CART]: 'VIEWED' } }), 'preview', [['click', 'Refresh']], { tree: { 'cart.ts': matches(/^\[x\]/), label: matches(/^\[x\]/), 'price.ts': matches(/^\[ \]/) }, github: { writes: 0 } });
row('VWD-06', 'R-VWD-2', 'a file changed since it was viewed says so', shop({ viewed: { [CART]: 'DISMISSED' } }), 'preview', [], { tree: { 'cart.ts': matches(/^\[ \].*👁 changed/) }, github: { writes: 0 } });
row('VWD-07', 'R-VWD-2', 'GitHub never takes a tick away', shop({ viewed: { [CART]: 'VIEWED' } }), 'preview', [['github', { viewed: { [CART]: 'UNVIEWED' } }], ['click', 'Refresh']], { tree: { 'cart.ts': matches(/^\[x\]/) }, github: { writes: 0 } });
row('VWD-24', 'R-VWD-3', 'after a refused mark, changing one\'s mind sends the new wish', shop({ viewed: { [CART]: 'VIEWED' } }), 'preview', [fault('unmarkFileAsViewed', 'refuse: scripted trouble', 1), tick('label', false), tick('total', false)], { github: { viewed: { [CART]: ABSENT } }, tree: { 'cart.ts': '[ ] 0/2' } });
row('VWD-25', 'R-VWD-2', 'GitHub\'s mark completes a file ticked in part', shop(), 'preview', [tick('label'), ['github', { viewed: { [CART]: 'VIEWED' } }], ['click', 'Refresh']], { tree: { total: matches(/^\[x\]/), 'cart.ts': matches(/^\[x\]/) }, github: { writes: 0 } });
row('VWD-12', 'R-VWD-4', 'ticks made before the review loaded stay; loading it writes nothing', shop(), 'list', [fault('reviewThreads', 'hold'), ...PREVIEW, tick('cart.ts'), ['release']], { github: { writes: 0 }, tree: { 'cart.ts': '[x] 2/2' } });
row('VWD-14', 'R-VWD-2', 'files after the first hundred are read too', { repo: MANY, github: { viewed: { 'many/f150.md': 'VIEWED' } } }, 'preview', [], { tree: { 'f150.md': matches(/^\[x\]/), 'f149.md': matches(/^\[ \]/) } });
row('VWD-13', 'R-VWD-5', 'of 202 files ticked at once, one in flight and 200 waiting are kept, the last says it was not sent', { repo: MANY }, 'preview', [fault('markFileAsViewed', 'hold'), ['tickAll', { under: 'many', on: true }]], { tree: { 'f200.md': matches(/👁 …/), 'f201.md': matches(/^\[x\].*not synced/) } });

module.exports = { scenarios, START, OPEN_CART, CART, WHY, shop, docs, pr, thread, pendingOn3, check, box, send, onThread, onComment, fault, tick, said, review, suggestion, apply, cartWith, PREVIEW };
