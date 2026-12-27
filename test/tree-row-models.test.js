'use strict';
// The row models of the change tree, built directly from small results: no provider, no
// vscode stub. Inputs are deep-frozen, so a builder that modified one would throw.
const test = require('node:test');
const assert = require('node:assert/strict');
const models = require('../src/views/changes/tree-row-models');

const deepFreeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
};

let at = 0;
const change = (relPath, label, extra = {}) => ({
  file: `/r/${relPath}`, relPath, label, namePos: ++at, startLine: at, staleCallers: 0, callerState: 'resolved',
  kinds: [{ id: 'body' }], score: 1, ...extra,
});
const resultOf = (extra = {}) => ({
  allChanged: [], findings: [], deleted: [], warnings: [], unanalysable: [], otherFiles: [], untested: [],
  mode: 'pr', base: { ref: 'origin/main', sha: '0123456789abcdef' }, changedFileCount: 1, testReachComputed: true, ...extra,
});

// The kinds of src/engine/signature.js, so a new kind there is covered by this table.
const { KIND } = require('../src/engine/signature');
const BODY = { id: 'body' };
const RISKY_KINDS = Object.values(KIND).filter((k) => k.id !== 'body');
const callersOf = (n, callState = 'unchanged') => Array.from({ length: n }, (_, i) => ({ label: `c${i}`, callState }));
const verdictOf = (extra) => models.classifyChangeVerdict({
  staleCallers: 0, callerState: 'resolved', kinds: [BODY], callers: callersOf(2), ...extra,
});

test('every risky kind and every caller outcome gets the level the review rules give it', () => {
  const table = [
    // [name, change, level, text]
    ['risky, one stale of three', { staleCallers: 1, callers: callersOf(3) }, 0, '1 of 3 callers not updated'],
    ['risky, all stale', { staleCallers: 2, callers: callersOf(2) }, 0, '2 of 2 callers not updated'],
    ['risky, stale and the search incomplete', { staleCallers: 1, callersComplete: false, callers: callersOf(1) }, 0, '1 of 1 caller not updated — more may be missing'],
    ['risky, stale, one edited nearby', { staleCallers: 2, staleChangedElsewhere: 1, callers: callersOf(3) }, 0, '2 of 3 callers not updated (1 edited nearby)'],
    ['risky, stale, edited nearby and incomplete', { staleCallers: 2, staleChangedElsewhere: 2, callersComplete: false, callers: callersOf(2) }, 0, '2 of 2 callers not updated (2 edited nearby) — more may be missing'],
    ['risky, stale, none edited nearby', { staleCallers: 1, staleChangedElsewhere: 0, callers: callersOf(1) }, 0, '1 of 1 caller not updated'],
    ['risky, search incomplete', { callersComplete: false, callers: callersOf(1, 'updated-at-call') }, 1, 'callers unknown'],
    ['risky, callers unknown', { callerState: 'unknown', callers: [] }, 1, 'callers unknown'],
    ['risky, a state the result does not define', { callerState: undefined, callers: [] }, 1, 'callers unknown'],
    ['risky, DI-built', { callerState: 'di', callers: [] }, 1, 'DI-constructed'],
    ['risky, all callers updated', { callers: callersOf(2, 'updated-at-call') }, 2, 'all callers updated'],
    ['risky, no callers', { callerState: 'none', callers: [] }, 2, 'no callers'],
    ['risky, old result without callersComplete', { callers: callersOf(1, 'updated-at-call'), callersComplete: undefined }, 2, 'all callers updated'],
  ];
  for (const kind of RISKY_KINDS) {
    for (const [name, extra, level, text] of table) {
      const v = verdictOf({ kinds: [BODY, kind], ...extra });
      assert.deepEqual([v.level, v.text], [level, text], `${kind.id}: ${name}`);
      assert.ok(v.sentence.includes(kind.label), `${kind.id}: ${name}: the sentence names the kind`);
    }
  }
});

test('a body-only change is not needs-attention, however many callers were left alone, unless its search failed', () => {
  const table = [
    ['callers, none touched', { staleCallers: 2, callers: callersOf(2) }, 3, 'called from 2 places'],
    ['one caller', { staleCallers: 1, callers: callersOf(1) }, 3, 'called from 1 place'],
    ['callers, search incomplete', { callersComplete: false, callers: callersOf(1) }, 3, 'called from 1 place'],
    ['callers unknown', { callerState: 'unknown', callers: [] }, 3, 'callers unknown'],
    ['incomplete and nothing found', { callerState: 'none', callersComplete: false, callers: [] }, 3, 'callers unknown'],
    ['a state the result does not define', { callerState: 'anything', callers: [] }, 3, 'callers unknown'],
    ['DI-built', { callerState: 'di', callers: [] }, 3, 'DI-constructed'],
    ['no callers', { callerState: 'none', callers: [] }, 4, 'no callers'],
  ];
  for (const [name, extra, level, text] of table) {
    const v = verdictOf(extra);
    assert.deepEqual([v.level, v.text], [level, text], name);
  }
});

// C7 F1: a caller search that failed and found nothing is level 1 and counts as needs
// attention. The flag is set as the engine sets it (`searchFailedWithoutCallers`).
test('F1: a failed caller search with no caller needs attention, for each of the three triggers', () => {
  const { searchFailedWithoutCallers } = require('../src/engine/caller-contract');
  const { needsAttention } = require('../src/views/changes/review-tree-model');
  const unknown = { state: 'unknown', callers: [], complete: false };
  const triggers = [
    ['the resolver threw', { ...unknown, reason: 'boom' }, { threw: true }, /the search reported "boom"/],
    ['timed out, the retry gave up or was skipped', { ...unknown, reason: 'vscode.provideIncomingCalls timed out after 5000 ms', retryable: true }, {}, /did not answer in time/],
    ['an empty answer that may hide a failed query (C#)', { ...unknown, reason: 'an empty answer can hide a failed query', emptyMayHideFailure: true }, {}, /can hide a failed query/],
  ];
  for (const [name, cs, options, why] of triggers) {
    const failed = searchFailedWithoutCallers(cs, options);
    assert.equal(failed, true, name);
    const change = { staleCallers: 0, kinds: [BODY], callerState: cs.state, callers: [], callersComplete: false,
      callersIncompleteReason: cs.reason, callersRetryable: cs.retryable === true, callersSearchFailed: failed };
    const v = models.classifyChangeVerdict(change);
    assert.deepEqual([v.level, v.text], [1, 'caller search failed'], name);
    assert.match(v.sentence, why, name);
    assert.match(v.sentence, /Refresh to search again, or check its callers by hand\.$/, name);
    assert.equal(needsAttention({ type: 'change', finding: change }), true, name);
  }
});

test('F1: unknown answers for other reasons, and incomplete answers with callers, stay quiet', () => {
  const { searchFailedWithoutCallers } = require('../src/engine/caller-contract');
  const { needsAttention } = require('../src/views/changes/review-tree-model');
  const unknown = { state: 'unknown', callers: [], complete: false };
  const quiet = [
    ['a value reference', { ...unknown, reason: 'referenced-as-value' }],
    ['a DI construction', { state: 'di', callers: [], complete: false, reason: 'pr files only' }],
    ['a property (C#, lasting)', { ...unknown, reason: 'a property: its uses are not calls' }],
    ['a syntax-only scope', { ...unknown, reason: 'python callers from syntax only: PR files' }],
    ['not computed', { ...unknown, reason: 'not computed: a language read from its text' }],
    ['an unanswered query that is not retryable', { ...unknown, reason: 'no call hierarchy item' }],
    ['callers found, then timed out', { state: 'resolved', callers: callersOf(1), complete: false, reason: 'timed out', retryable: true }],
    ['callers found, empty-answer guard', { state: 'resolved', callers: callersOf(1), complete: false, reason: 'x', emptyMayHideFailure: true }],
    ['callers found, the resolver threw', { state: 'resolved', callers: callersOf(1), complete: false, reason: 'x' }, { threw: true }],
    ['a finished search with no caller', { state: 'none', callers: [], complete: true }],
  ];
  for (const [name, cs, options] of quiet) {
    const failed = searchFailedWithoutCallers(/** @type {any} */ (cs), options);
    assert.equal(failed, false, name);
    const change = { staleCallers: 0, kinds: [BODY], callerState: cs.state, callers: cs.callers, callersComplete: cs.complete,
      callersIncompleteReason: cs.reason ?? null, callersSearchFailed: failed };
    assert.ok(models.classifyChangeVerdict(change).level >= 3, name);
    assert.equal(needsAttention({ type: 'change', finding: change }), false, name);
  }
  // A flag with callers (never set by the engine) does not override the callers.
  assert.equal(verdictOf({ callersSearchFailed: true, callersComplete: false, callers: callersOf(1) }).text, 'called from 1 place');
});

test('the sentence keeps the facts the row cannot: stale count, missing callers, why unknown', () => {
  const kinds = [BODY, KIND.NEW_THROW];
  assert.match(verdictOf({ kinds, staleCallers: 1, callers: callersOf(3) }).sentence, /1 of 3 callers? was not changed on the call line/);
  assert.match(verdictOf({ kinds, staleCallers: 2, callers: callersOf(3) }).sentence, /2 of 3 callers were not changed/);
  assert.match(verdictOf({ kinds, staleCallers: 1, callersComplete: false, callers: callersOf(1) }).sentence, /More callers may be missing/);
  assert.doesNotMatch(verdictOf({ kinds, staleCallers: 1, callers: callersOf(1) }).sentence, /may be missing/);
  assert.match(verdictOf({ callersComplete: false, callers: callersOf(2) }).sentence, /More callers may be missing/);
  assert.doesNotMatch(verdictOf({ callers: callersOf(2) }).sentence, /may be missing/);
  const unknown = (extra) => verdictOf({ kinds, callerState: 'unknown', callers: [], callersComplete: false, ...extra }).sentence;
  assert.match(unknown({ callersIncompleteReason: 'referenced-as-value' }), /passed around as a value/);
  assert.match(unknown({ callersIncompleteReason: 'query-failed' }), /the search reported "query-failed"/);
  // G7: a Go method sharing an interface with code outside the repository.
  assert.match(verdictOf({ kinds, callersComplete: false, callersIncompleteReason: 'implements-outside-interface', callers: callersOf(1, 'updated-at-call') }).sentence,
    /more may be missing: it is a method that shares an interface with code outside this repository, so calls through that interface are not listed/);
  assert.match(unknown({ callersIncompleteReason: "used in a file the editor's search did not reach (tests/a.spec.ts)" }),
    /could not be found: it is used in a file the editor's search did not reach \(tests\/a\.spec\.ts\)\. Check its users by hand\./);
  assert.match(unknown({ callersIncompleteReason: undefined }), /did not say why/);
  assert.match(verdictOf({ kinds, callersComplete: false, callersIncompleteReason: 'referenced-as-value', callers: callersOf(1, 'updated-at-call') }).sentence,
    /callers found so far are updated, but more may be missing: it is passed around as a value/);
  assert.match(verdictOf({ kinds, callerState: 'di', callers: [] }).sentence, /DI container/);
});

test('the worst verdict of several rows is the lowest level, the first on a tie', () => {
  const rowOf = (label, extra) => ({ type: 'finding', label, finding: change('a.ts', label, extra) });
  const rows = [rowOf('a', {}), rowOf('b', { callerState: 'unknown', kinds: [RISKY_KINDS[0]] }), rowOf('c', { callerState: 'none', callers: [] }), rowOf('d', { callerState: 'unknown', kinds: [RISKY_KINDS[1]] })];
  assert.deepEqual(models.classifyWorstRowVerdict(rows), models.classifyChangeVerdict(rows[1].finding));
  assert.equal(models.classifyWorstRowVerdict([{ type: 'outside', ranges: [[1, 1]] }, rows[2]]).level, 4);
  assert.equal(models.classifyWorstRowVerdict([{ type: 'outside', ranges: [[1, 1]] }, { type: 'deleted' }]).level, 1);
});

test('a file status is looked up as given, then with forward slashes', () => {
  const result = { fileStatus: { 'src/a.ts': 'added' } };
  assert.equal(models.getFileStatus(result, 'src/a.ts'), 'added');
  assert.equal(models.getFileStatus(result, 'src\\a.ts'), 'added');
  assert.equal(models.getFileStatus(result, 'src/b.ts'), undefined);
  assert.equal(models.getFileStatus({}, 'src/a.ts'), undefined);
  assert.equal(models.getFileStatus(result, null), undefined);
});

test('the placeholder row explains every state without a result, and there is none with one', () => {
  const label = (view) => models.buildPlaceholderRows({ phase: 'ready', busy: false, state: null, ...view })?.map((r) => r.label);
  assert.deepEqual(label({ phase: 'starting' }), ['Preparing…']);
  assert.deepEqual(label({ phase: 'preparing', state: { result: resultOf() } }), ['Preparing…']);
  assert.deepEqual(label({ phase: 'analysing' }), ['Analysing…']);
  assert.deepEqual(label({ busy: true, state: { result: resultOf() } }), ['Analysing…']);
  // Idle has no rows on purpose: with no children the view shows its welcome screen (package.json).
  assert.deepEqual(label({ state: {} }), []);
  assert.deepEqual(label({ state: { error: 'boom' } }), ['boom']);
  assert.equal(label({ state: { result: resultOf({ otherFiles: [{ path: 'notes.md', status: 'added' }] }) } }), undefined);
  assert.deepEqual(label({ state: { result: resultOf() } }), [], 'nothing changed: the welcome screen speaks');
});

test('notice rows: the preview notice first, then one row per warning and per unanalysed component', () => {
  const local = models.buildNoticeRows(deepFreeze(resultOf({ warnings: ['w1', 'w2'], unanalysable: [{ count: 2, component: 'legacy' }] })));
  assert.deepEqual(local.map((r) => [r.type, r.icon, r.label]), [
    ['message', 'warning', 'w1'], ['message', 'warning', 'w2'], ['message', 'circle-slash', "2 file(s) in 'legacy' not analysed"],
  ]);
  const preview = models.buildNoticeRows(deepFreeze(resultOf({ tierA: true, changedFileCount: 4, warnings: ['w'] })));
  assert.deepEqual(preview.map((r) => r.label), ['Preview — PR files only (4 file(s))', 'w']);
  assert.equal(preview[0].desc, 'Preview: callers outside this PR and tests are not searched.');
  assert.deepEqual(models.buildNoticeRows(resultOf()), []);
});

test('an incomplete caller list says whether anything was found', () => {
  assert.equal(models.buildIncompleteCallersRow('why', true).label, 'More callers may be missing');
  assert.deepEqual(models.buildIncompleteCallersRow('why', false),
    { type: 'message', icon: 'warning', label: 'Callers could not be loaded', desc: 'refresh to retry', tooltip: 'why' });
});

test('every message the root read emits for the whole review is a notice, except the progress row', () => {
  const rows = models.buildNoticeRows({
    callersPending: true, tierA: true, changedFileCount: 3, warnings: ['fetched origin/main'], unanalysable: [{ component: 'web', count: 2 }],
    otherFiles: [], callersScope: [],
  });
  assert.deepEqual(rows.map((r) => [r.label, r.notice]), [
    ['Resolving callers…', undefined],
    ['Preview — PR files only (3 file(s))', 'preview'],
    ['fetched origin/main', 'warning'],
    ["2 file(s) in 'web' not analysed", 'unanalysable'],
  ]);
  const progress = rows.filter((r) => !r.notice);
  assert.equal(progress.length, 1, 'one progress row');
  assert.match(progress[0].icon, /loading/);
});
