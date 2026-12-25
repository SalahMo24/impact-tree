// @ts-check
'use strict';
// Golden sequences of the pull request review: several steps in one window, checked after each.
// Where the review remembers something between actions (a file's mark, a thread's state, an
// open edit, the summary being written), what can go wrong is the step from one state to the
// next, so each sequence walks those steps and says after every one what GitHub holds (`writes`
// counts what was sent, so an extra write shows) and what the window shows. `drawn` compares the
// threads in the diff with GitHub's. Format: scenarios.js, plus `then('words', {...})` as a step.

const { matches, someItem, unordered } = require('../harness/expect');
const { HEAD, SHOP } = require('./repos');
const { CART, WHY, shop, docs, thread, pendingOn3, check, box, send, onThread, onComment, fault, tick, said, review, suggestion, apply, cartWith } = require('./scenarios');

/** @typedef {[string, any?]} Step */
/** @type {import('./scenarios').Row[]} */
const sequences = [];
/** The last step is the row's outcome. @param {string} id @param {string} req @param {string} name @param {any} given @param {any} from @param {Step[]} steps */
const sequence = (id, req, name, given, from, steps) => { const last = steps[steps.length - 1]; sequences.push({ id, req, name, given, from, when: steps.slice(0, -1), then: last[1] }); };
/** @param {string} at @param {Record<string, any>} expected @returns {Step} */
const then = (at, expected) => ['then', { at, ...expected }];
const refresh = /** @type {Step} */ (['click', 'Refresh']);
const github = (/** @type {any} */ change) => /** @type {Step} */ (['github', change]);
const REFUSED = 'refuse: scripted trouble';

// ---- a file's Viewed mark: GitHub's state x the ticks x idle, sending, failed ----------------
/** The mark GitHub holds for cart.ts, what was sent so far, and the file's row. @param {string} at @param {string} mark @param {number} writes @param {any} row */
const marked = (at, mark, writes, row, more = {}) => then(at, { github: { viewed: { [CART]: mark === 'UNVIEWED' ? undefined : mark }, writes }, tree: { 'cart.ts': row }, ...more });
const file = tick('cart.ts'), part = tick('label'), other = tick('total'), unpart = tick('label', false), unfile = tick('cart.ts', false);
sequence('VSQ-01', 'R-VWD-1', 'the mark follows the ticks, one write per change of mind', shop(), 'preview', [
  part, marked('one of two ticked', 'UNVIEWED', 0, '[ ] 1/2'), other, marked('all ticked', 'VIEWED', 1, '[x] 2/2'),
  unpart, marked('one unticked', 'UNVIEWED', 2, '[ ] 1/2'), file, marked('the file ticked', 'VIEWED', 3, '[x] 2/2'), refresh, marked('refreshed', 'VIEWED', 3, '[x] 2/2'),
  unfile, marked('the file unticked', 'UNVIEWED', 4, '[ ] 0/2'), refresh, marked('refreshed again', 'UNVIEWED', 4, '[ ] 0/2')]);
sequence('VSQ-02', 'R-VWD-2', 'a file changed since it was viewed, ticked change by change: one mark, no unmark', shop({ viewed: { [CART]: 'DISMISSED' } }), 'preview', [
  marked('at first', 'DISMISSED', 0, matches(/👁 changed/)), part, marked('one ticked', 'DISMISSED', 0, matches(/👁 changed/)),
  unpart, marked('and unticked', 'DISMISSED', 0, matches(/👁 changed/)), part, other, marked('all ticked', 'VIEWED', 1, '[x] 2/2')]);
sequence('VSQ-03', 'R-VWD-2', 'the same, ticked at once; then pushed over again', shop({ viewed: { [CART]: 'DISMISSED' } }), 'preview', [
  file, marked('ticked', 'VIEWED', 1, '[x] 2/2'), github({ viewed: { [CART]: 'DISMISSED' } }), refresh, marked('GitHub dropped the mark', 'DISMISSED', 1, '[x] 2/2'),
  unpart, marked('one unticked', 'DISMISSED', 1, matches(/^\[ \].*👁 changed/)), part, marked('ticked again', 'VIEWED', 2, '[x] 2/2')]);
sequence('VSQ-04', 'R-VWD-3', 'a refused mark: refresh, change of mind, try again', shop(), 'preview', [
  fault('markFileAsViewed', REFUSED), file, marked('refused', 'UNVIEWED', 0, matches(/^\[x\].*not synced/)), refresh, marked('refreshed', 'UNVIEWED', 0, matches(/^\[x\].*not synced/)),
  ['rowAction', { row: 'cart.ts', title: 'Retry Viewed on GitHub' }], marked('refused again', 'UNVIEWED', 0, matches(/^\[x\].*not synced/)),
  unpart, marked('unticked: GitHub already agrees', 'UNVIEWED', 0, '[ ] 1/2'), ['repair'], part, marked('ticked', 'VIEWED', 1, '[x] 2/2')]);
sequence('VSQ-05', 'R-VWD-3', 'a refused unmark: refresh, then Retry', shop({ viewed: { [CART]: 'VIEWED' } }), 'preview', [
  fault('unmarkFileAsViewed', REFUSED), unpart, marked('refused', 'VIEWED', 0, matches(/^\[ \].*not synced/)), refresh, marked('refreshed', 'VIEWED', 0, matches(/^\[ \].*not synced/), { 'rowActions cart.ts': someItem('Retry Viewed on GitHub') }),
  ['repair'], ['rowAction', { row: 'cart.ts', title: 'Retry Viewed on GitHub' }], marked('retried', 'UNVIEWED', 1, '[ ] 1/2'), refresh, marked('refreshed again', 'UNVIEWED', 1, '[ ] 1/2')]);
sequence('VSQ-06', 'R-VWD-3', 'a refused mark GitHub got another way', shop(), 'preview', [
  fault('markFileAsViewed', REFUSED), file, github({ viewed: { [CART]: 'VIEWED' } }), refresh, marked('GitHub agrees', 'VIEWED', 0, '[x] 2/2'), unpart, marked('unticked', 'UNVIEWED', 1, '[ ] 1/2')]);
sequence('VSQ-07', 'R-VWD-4', 'unticked while the mark is being sent', shop(), 'preview', [
  fault('markFileAsViewed', 'hold'), file, marked('sending', 'UNVIEWED', 0, matches(/👁 …/)), unpart, marked('changed', 'UNVIEWED', 0, matches(/^\[ \].*👁 …/)), ['release'], marked('both sent', 'UNVIEWED', 2, '[ ] 1/2'), refresh, marked('refreshed', 'UNVIEWED', 2, '[ ] 1/2')]);
sequence('VSQ-08', 'R-VWD-4', 'unticked and ticked while it is being sent: once is enough', shop(), 'preview', [
  fault('markFileAsViewed', 'hold'), file, unpart, part, ['release'], marked('sent', 'VIEWED', 1, '[x] 2/2')]);
sequence('VSQ-09', 'R-VWD-4', 'ticked again while the unmark is being sent', shop({ viewed: { [CART]: 'VIEWED' } }), 'preview', [
  fault('unmarkFileAsViewed', 'hold'), unpart, part, ['release'], marked('both sent', 'VIEWED', 2, '[x] 2/2')]);
sequence('VSQ-10', 'R-VWD-4', 'other files wait their turn, and one that changed back is not sent', shop(), 'preview', [
  fault('markFileAsViewed', 'hold'), file, tick('price.ts'), tick('cart.md'), tick('price.ts', false), ['release'],
  then('released', { github: { viewed: { [CART]: 'VIEWED', 'src/price.ts': undefined, 'docs/cart.md': 'VIEWED' }, writes: 2 }, tree: { 'price.ts': '[ ] 0/2', 'cart.md': '[x]' } })]);
sequence('VSQ-11', 'R-VWD-4', 'ticked while a refresh runs, and after one failed', shop(), 'preview', [
  fault('reviewThreads', 'hold'), refresh, file, marked('refreshing', 'UNVIEWED', 0, matches(/^\[x\].*👁 …/)), ['release'], marked('refreshed', 'VIEWED', 1, '[x] 2/2'),
  fault('reviewThreads', REFUSED), refresh, unpart, marked('the refresh failed', 'VIEWED', 1, matches(/^\[ \].*👁 …/)), ['repair'], refresh, marked('loaded', 'UNVIEWED', 2, '[ ] 1/2')]);
sequence('VSQ-12', 'R-VWD-4', 'the mark was sent and reading it back failed', shop(), 'preview', [
  fault('reviewThreads', REFUSED), file, marked('sent', 'VIEWED', 1, matches(/^\[x\]/)), unpart, marked('unticked', 'VIEWED', 1, matches(/^\[ \]/)), ['repair'], refresh, marked('loaded', 'UNVIEWED', 2, '[ ] 1/2')]);

// ---- a thread: posted or draft x resolved x folded x being edited ----------------------------
sequence('TSQ-01', 'R-THR-3', 'resolved and reopened again and again; folding follows only a change', shop({ threads: [WHY] }), 'diff', [
  onThread('Why', 'Resolve conversation'), then('resolved', { drawn: CART, threads: [{ open: false, actions: ['Unresolve conversation'] }], github: { writes: 1 } }),
  onThread('Why', 'Unresolve conversation'), then('reopened', { drawn: CART, threads: [{ open: true, actions: ['Resolve conversation'] }], github: { writes: 2 } }),
  ['fold', { thread: 'Why', open: false }], send('Reply', 'Marketing', 'Why'), then('folded by hand, then answered', { drawn: CART, threads: [{ open: false }], github: { writes: 3 } }),
  onThread('Why', 'Resolve conversation'), ['fold', { thread: 'Why', open: true }], github({ edit: [0, 'Why 0.9, really?'] }), refresh, then('resolved, unfolded, edited elsewhere', { drawn: CART, threads: [{ open: true }] }),
  onThread('Why', 'Unresolve conversation'), onThread('Why', 'Resolve conversation'), then('and resolved', { drawn: CART, threads: [{ open: false }], github: { writes: 6 } })]);
sequence('TSQ-02', 'R-THR-3', 'refused, then done; and resolved by someone else', shop({ threads: [WHY] }), 'diff', [
  fault('resolveReviewThread', REFUSED), onThread('Why', 'Resolve conversation'), then('refused', { drawn: CART, threads: [{ open: true }], window: said(/^error: Impact Tree: could not resolve the thread — .*scripted trouble/) }),
  ['repair'], onThread('Why', 'Resolve conversation'), then('done', { drawn: CART }), fault('unresolveReviewThread', REFUSED), onThread('Why', 'Unresolve conversation'), then('reopening refused', { drawn: CART, threads: [{ open: false }], window: said(/could not unresolve the thread/) }),
  github({ thread: thread('Another') }), refresh, github({ resolve: 1 }), refresh, then('the other one resolved elsewhere', { drawn: CART, threads: unordered([{ open: false }, { open: false }]) })]);
const MINE = thread('Mine', { comments: [{ body: 'Mine' }] });
const mine = (/** @type {string} */ at, /** @type {string} */ body, /** @type {boolean} */ editing, /** @type {number} */ writes, more = {}) => then(at, { threads: [{ comments: [{ body, editing }] }], github: { writes }, ...more });
const edit = (/** @type {string} */ body) => onComment(body, 'Edit');
sequence('TSQ-03', 'R-THR-5', 'one comment edited: cancelled, unchanged, refused and cancelled, refused and saved, saved twice', shop({ threads: [MINE] }), 'diff', [
  edit('Mine'), mine('open', 'Mine', true, 0), onComment('Mine', 'Cancel', 'Draft'), mine('cancelled', 'Mine', false, 0), edit('Mine'), onComment('Mine', 'Save'), mine('unchanged', 'Mine', false, 0),
  fault('updatePullRequestReviewComment', REFUSED), edit('Mine'), onComment('Mine', 'Save', 'Better'), mine('refused', 'Better', true, 0, { window: said(/could not save your edit.*scripted trouble/) }), onComment('Better', 'Cancel'), mine('refused, then cancelled', 'Mine', false, 0),
  edit('Mine'), onComment('Mine', 'Save', 'Better'), ['repair'], onComment('Better', 'Save'), mine('refused, then saved', 'Better', false, 1), edit('Better'), onComment('Better', 'Cancel', 'x'), mine('cancel goes back to the saved text', 'Better', false, 1),
  edit('Better'), onComment('Better', 'Save', 'Best'), mine('saved again', 'Best', false, 2, { drawn: CART })]);
sequence('TSQ-04', 'R-THR-5', 'an open edit outlives refreshes and then shows what was missed', shop({ threads: [MINE] }), 'diff', [
  edit('Mine'), github({ edit: [0, 'From the web'], thread: thread('Another') }), refresh, then('refreshed', { threads: someItem({ comments: [{ body: 'Mine', editing: true }] }) }),
  onComment('Mine', 'Cancel'), then('cancelled', { drawn: CART })]);
const MIXED = thread('Why', { comments: [{ by: 'bob', body: 'Why' }] });
const pending = (/** @type {number} */ n) => ({ pending: n < 0 ? null : { comments: n } });
sequence('TSQ-05', 'R-CMT-2', 'a whole review: comments, a reply, an edit, a deletion, and sent', shop({ threads: [MIXED] }), 'diff', [
  box(3), send('Start review', 'First'), then('started', { drawn: CART, github: pending(1), window: { status: someItem('✎ 1 pending · Submit review…') } }),
  box(26), send('Add review comment', 'Second'), then('a second', { drawn: CART, github: pending(2), page: { shows: ['Your pending review has 2 comments:', 'src/cart.ts:3 First', 'src/cart.ts:26 Second'] } }),
  send('Add to review', 'Well', 'Why'), then('a reply', { drawn: CART, github: pending(3), tree: { 'cart.ts': matches(/💬 1 .*✎ 3/) }, threads: someItem({ label: 'Unresolved', reply: ['Add to review'], actions: ['Resolve conversation'] }) }),
  onComment('Second', 'Edit'), onComment('Second', 'Save', 'Changed'), then('edited', { drawn: CART, github: pending(3) }), onThread('Why', 'Resolve conversation'), then('resolved meanwhile', { drawn: CART, github: pending(3) }),
  onComment('Well', 'Delete pending comment'), then('the reply deleted', { drawn: CART, github: pending(2), window: { status: someItem('✎ 2 pending · Submit review…') } }), refresh, then('refreshed', { drawn: CART, github: pending(2) }),
  ['type', 'All in all'], ['click', 'Submit Review'], then('sent', { drawn: CART, github: { pending: null, reviews: [review('COMMENTED', 'All in all')] }, window: { status: [matches(/looked at/)] }, page: { boxes: [''], buttons: { Comment: 'disabled' } }, tree: { 'cart.ts': '[ ] 💬 2 · 0/2' } }),
  box(4), send('Comment now', 'After'), then('and a comment after it', { drawn: CART, github: { pending: null } })]);
sequence('TSQ-06', 'R-CMT-4', 'refused, cancelled, and started again', shop(), 'diff', [
  fault('addPullRequestReviewThread', REFUSED), box(3), send('Start review', 'Why?'), then('refused', { github: pending(-1), box: 'Why?', page: { hides: ['pending review'] } }), ['repair'], send('Start review', 'Why?'), then('sent from the same box', { drawn: CART, github: pending(1), box: '' }),
  fault('addPullRequestReviewThread', REFUSED), box(26), send('Add review comment', 'Also'), then('the second refused', { github: pending(1), box: 'Also' }), ['repair'], send('Add review comment', 'Also'), then('and sent', { drawn: CART, github: pending(2) }),
  ['answers', ['Cancel review']], ['click', 'Cancel review'], then('cancelled', { drawn: CART, github: { ...pending(-1), threads: [], reviews: [] }, page: { hides: ['pending review'], buttons: { Comment: 'disabled' } }, tree: { 'cart.ts': '[ ] 0/2' } }),
  box(3), send('Comment now', 'Posted'), then('posted at once', { drawn: CART, github: { ...pending(-1), reviews: [review('COMMENTED')] } })]);
sequence('TSQ-07', 'R-THR-1', 'two threads on one line with the same words stay apart', shop({ threads: [thread('Same'), thread('Same'), thread('Same', { side: 'LEFT' })] }), 'diff', [
  then('drawn', { drawn: CART }), onThread('Same', 'Resolve conversation'), then('one resolved', { drawn: CART, github: { writes: 1, threads: unordered([{ resolved: true }, { resolved: false }, { resolved: false }]) } }),
  send('Reply', 'To one', 'Same'), then('one answered', { drawn: CART }), github({ thread: thread('New') }), refresh, then('a fourth', { drawn: CART })]);

// ---- the summary: written x saved x being sent x refused x the tab closed --------------------
const summary = (/** @type {string} */ at, /** @type {string} */ text, more = {}) => then(at, { page: { boxes: [text], ...more } });
const sent = (/** @type {string[]} */ ...bodies) => ({ github: { reviews: bodies.map((b) => review('COMMENTED', b)), writes: bodies.length } });
/** @type {Step} */ const COMMENT = ['click', 'Comment'];
/** @type {Step[]} */ const REOPEN = [['closeTab'], ['palette', 'Open pull request tab']];
sequence('DSQ-01', 'R-SUB-5', 'the summary through refreshes and closed tabs, sent, and gone for good', docs(), 'preview', [
  ['type', 'One'], refresh, summary('refreshed', 'One', { buttons: { Comment: 'enabled' } }), ...REOPEN, summary('reopened', 'One', { buttons: { Comment: 'enabled' } }), ['type', 'Two'], ...REOPEN, summary('changed, reopened', 'Two'), tick('a.md'), summary('a tick redraws the page', 'Two'),
  COMMENT, summary('sent', ''), refresh, summary('refreshed after', ''), ...REOPEN, summary('reopened after', ''), ['type', 'Three'], refresh, summary('a new one', 'Three'), ['type', ''], ...REOPEN, then('emptied', { page: { boxes: [''] }, github: { reviews: [review('COMMENTED', 'Two')] } })]);
sequence('DSQ-02', 'R-SUB-5', 'words written while the review is being sent are the next summary', docs(), 'preview', [
  fault('addPullRequestReview', 'hold'), ['type', 'One'], COMMENT, summary('sending', 'One', { shows: ['Submitting your review…'] }), ['type', 'Two'], ['release'], then('sent', { page: { boxes: ['Two'], buttons: { Comment: 'enabled' } }, ...sent('One') }),
  refresh, summary('refreshed', 'Two'), COMMENT, then('sent too', { page: { boxes: [''] }, ...sent('One', 'Two') })]);
sequence('DSQ-03', 'R-SUB-4', 'refused, changed, sent', docs(), 'preview', [
  fault('addPullRequestReview', REFUSED), ['type', 'One'], COMMENT, then('refused', { page: { boxes: ['One'], shows: [/The review was not submitted: .*scripted trouble/], buttons: { Comment: 'enabled' } }, github: { reviews: [] }, window: said(/^error: Impact Tree: The review was not submitted/) }), refresh, summary('refreshed', 'One'), ...REOPEN, summary('reopened', 'One'),
  ['type', 'Two'], ['repair'], COMMENT, then('sent', { page: { boxes: [''], hides: ['was not submitted'] }, ...sent('Two') })]);
sequence('DSQ-04', 'R-SUB-5', 'the tab closed while the review is being sent', docs(), 'preview', [
  fault('addPullRequestReview', 'hold'), ['type', 'One'], COMMENT, ['closeTab'], ['release'], then('sent', { window: { tabs: [], ...said('info: Review submitted: you commented on PR #7') }, ...sent('One') }), ['palette', 'Open pull request tab'], summary('opened again', '')]);
sequence('DSQ-05', 'R-SUB-5', 'other actions leave the summary alone', shop({ threads: [WHY, ...pendingOn3('First')] }), 'diff', [
  ['type', 'Words'], onThread('Why', 'Resolve conversation'), summary('a thread resolved', 'Words'), ['answers', ['Cancel review']], ['click', 'Cancel review'], summary('the pending review cancelled', 'Words', { buttons: { Comment: 'enabled' } }),
  ['click', 'Merge…'], summary('a merge not confirmed', 'Words'), ['answers', ['Create a merge commit']], ['click', 'Merge…'], summary('merged', 'Words')]);
sequence('DSQ-06', 'R-SUB-2', 'Approve opens and closes with what is open', shop(), 'preview', [
  then('a change not looked at', { page: { buttons: { Approve: 'disabled' } } }), tick('gone'), then('looked at', { page: { buttons: { Approve: 'enabled' }, hides: ['Before you approve'] } }),
  github({ thread: WHY }), refresh, then('someone asks', { page: { buttons: { Approve: 'disabled' }, shows: ['1 thread is unresolved', '1 of 1 looked at'] } }), ['click', 'Approve anyway'], then('anyway', { page: { buttons: { Approve: 'enabled' } } }), ['click', 'Approve anyway'], then('or not', { page: { buttons: { Approve: 'disabled' } } }),
  github({ resolve: 0 }), refresh, then('answered', { page: { buttons: { Approve: 'enabled' } } }), tick('gone', false), then('unticked', { page: { buttons: { Approve: 'disabled' }, shows: ['0 of 1 looked at'] } })]);
sequence('DSQ-07', 'R-SUB-2', 'Approve waits while it is not known what is left to look at', docs(), 'list', [
  fault('/pulls/7/files', 'hold'), ['answers', ['Preview impact']], ['clickRow', '#7'], then('still analysing', { page: { shows: ['which changes are left is not known'], buttons: { Approve: 'disabled' } } }), ['release'], then('analysed', { page: { hides: ['Before you approve'], buttons: { Approve: 'enabled' } } })]);

// ---- merging ---------------------------------------------------------------------------------
sequence('MSQ-01', 'R-MRG-4', 'not confirmed, refused, blocked, and merged at last', shop(), 'preview', [
  ['choose', 'Squash and merge'], ['click', 'Merge…'], then('not confirmed', { github: { state: 'OPEN', writes: 0 } }), fault('mergePullRequest', REFUSED), ['choose', 'Squash and merge'], ['answers', ['Squash and merge']], ['click', 'Merge…'], then('refused', { page: { shows: ['GitHub refused the merge:'], buttons: { 'Merge…': 'enabled' } } }),
  ['repair'], github({ pr: { mergeStateStatus: 'BEHIND' } }), refresh, then('behind', { page: { buttons: { 'Merge…': 'disabled' } } }), github({ pr: { mergeStateStatus: 'CLEAN' } }), refresh, ['choose', 'Rebase and merge'], ['answers', ['Rebase and merge']], ['click', 'Merge…'],
  then('merged', { github: { state: 'MERGED', merged: 'REBASE', writes: 1 }, page: { shows: ['Merged into main as abcdef1.'], hides: ['refused'] } })]);
sequence('MSQ-02', 'R-CHK-3', 'checks of one name are different checks, on one page and across pages', shop({ pr: { mergeStateStatus: 'BLOCKED' }, checks: [check('build', 'SUCCESS', { workflow: 'CI' }), check('build', 'FAILURE', { workflow: 'Nightly', required: true }), ...Array.from({ length: 120 }, () => check('unit')), check('build', 'FAILURE', { workflow: 'Release', required: true }), check('unit', 'RUNNING', { required: true })] }), 'preview', [
  then('all counted', { page: { shows: ['2 failing, 1 pending, 121 passed', 'build · Nightly', 'build · Release', 'Merging is blocked: Required check build failed Required check build failed Required check unit has not finished'] } })]);

// ---- suggestions and callers -----------------------------------------------------------------
sequence('SSQ-01', 'R-SUG-2', 'applied once; the second time the line is no longer the one it was written on', shop({ threads: [thread('s', { comments: [{ by: 'bob', body: suggestion('  return 1;') }] })] }), 'checkoutDiff', [
  apply, then('applied', { [`document ${CART}`]: { text: cartWith(3, 3, '  return 1;'), unsaved: true } }), apply, then('refused', { [`document ${CART}`]: { text: cartWith(3, 3, '  return 1;') }, window: said(/Line 3 of src\/cart\.ts changed since/) }),
  ['edit', { path: CART, text: HEAD.cart }], apply, then('undone, applied again', { [`document ${CART}`]: { text: cartWith(3, 3, '  return 1;') } })]);
const outside = '\n\n---\n**Caller outside this PR\'s diff:** `one` in `src/cart.ts`, line 14: not changed by this PR.\nhttps://github.com/acme/shop/blob/{head}/src/cart.ts#L14';
sequence('SSQ-02', 'R-CAL-1', 'a call in a changed file, on a line the diff does not show', { repo: SHOP }, 'checkout', [
  ['rowAction', { row: 'price > one', title: 'Comment on this call' }], then('a draft on the change', { threads: [{ path: 'src/price.ts', lines: '1', label: matches(/^About caller one/) }] }), send('Comment now', 'Rounds'), then('sent', { github: { threads: [{ path: 'src/price.ts', line: 1, comments: [`rev: Rounds${outside}`] }] } })]);

module.exports = { sequences };
