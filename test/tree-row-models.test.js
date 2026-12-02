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
const uriOf = (file, pos) => (file ? `uri:${file}${pos == null ? '' : `#${pos}`}` : null);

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

test('a body-only sentence agrees with how many callers are unchanged: none, one, several', () => {
  const sentence = (callers) => verdictOf({ callers }).sentence;
  const updated = (n) => callersOf(n, 'updated-at-call');
  const lead = 'Only the body changed: the signature is the same, so callers still compile. ';
  assert.equal(sentence(updated(1)), `${lead}Its caller was updated too; check it still gets the behaviour it relies on.`);
  assert.equal(sentence(updated(3)), `${lead}All 3 callers were updated too; check they still get the behaviour they rely on.`);
  assert.equal(sentence(callersOf(1)), `${lead}1 of 1 caller is unchanged, which is expected; check it still gets the behaviour it relies on.`);
  assert.equal(sentence([...callersOf(1), ...updated(2)]), `${lead}1 of 3 callers is unchanged, which is expected; check it still gets the behaviour it relies on.`);
  assert.equal(sentence([...callersOf(2), ...updated(1)]), `${lead}2 of 3 callers are unchanged, which is expected; check they still get the behaviour they rely on.`);
  assert.equal(sentence(callersOf(4)), `${lead}4 of 4 callers are unchanged, which is expected; check they still get the behaviour they rely on.`);
  assert.match(verdictOf({ callers: updated(2), callersComplete: false }).sentence, /All 2 callers were updated too; .* More callers may be missing\.$/);
});

test('deleted symbols and outside-functions rows have fixed verdicts', () => {
  assert.deepEqual(models.classifyDeletedVerdict(), { level: 1, text: 'deleted', sentence: models.classifyDeletedVerdict().sentence });
  assert.match(models.classifyDeletedVerdict().sentence, /removed/);
  assert.match(models.classifyDeletedVerdict().sentence, /not searched/);
  assert.doesNotMatch(models.classifyDeletedVerdict().sentence, /nothing (in the analysed code )?(still )?calls|no(thing| one) (still )?call/i, 'it does not claim nothing calls it');
  const outside = models.classifyOutsideVerdict([[1, 4], [22, 22]]);
  assert.deepEqual([outside.level, outside.text], [4, 'lines 1–4, 22']);
  assert.match(outside.sentence, /not inside any function/);
  assert.equal(models.classifyOutsideVerdict([[9.5, 9.5]]).text, 'deleted before line 10');
});

test('the worst verdict of several rows is the lowest level, the first on a tie', () => {
  const rowOf = (label, extra) => ({ type: 'finding', label, finding: change('a.ts', label, extra) });
  const rows = [rowOf('a', {}), rowOf('b', { callerState: 'unknown', kinds: [RISKY_KINDS[0]] }), rowOf('c', { callerState: 'none', callers: [] }), rowOf('d', { callerState: 'unknown', kinds: [RISKY_KINDS[1]] })];
  assert.deepEqual(models.classifyWorstRowVerdict(rows), models.classifyChangeVerdict(rows[1].finding));
  assert.equal(models.classifyWorstRowVerdict([{ type: 'outside', ranges: [[1, 1]] }, rows[2]]).level, 4);
  assert.equal(models.classifyWorstRowVerdict([{ type: 'outside', ranges: [[1, 1]] }, { type: 'deleted' }]).level, 1);
});

test('a row takes the verdict of what it holds, and a row without a symbol is not a change', () => {
  assert.equal(models.classifyRowVerdict({ type: 'finding', finding: change('a.ts', 'f', { callerState: 'unknown', kinds: [RISKY_KINDS[0]] }) }).level, 1);
  assert.equal(models.classifyRowVerdict({ type: 'outside', ranges: [[3, 3]] }).level, 4);
  assert.equal(models.classifyRowVerdict({ type: 'deleted' }).level, 1);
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

test('change rows mark shared labels, carry reach notes, and ask for one decoration each', () => {
  const web = change('web/u.ts', 'helper', { testState: 'uncovered' });
  const api = change('api/u.ts', 'helper', { testState: 'covered' });
  const solo = change('s.ts', 'solo', { testState: 'unknown', testReachIncompleteReason: 'budget' });
  const bare = change('b.ts', 'bare', { testState: 'unknown' });
  const deferred = change('d.ts', 'deferred', { testState: 'not-computed' });
  const result = deepFreeze(resultOf({ allChanged: [web, api, solo, bare, deferred], fileStatus: { 'web/u.ts': 'modified' }, reachDepth: 3 }));
  const { rows, decorations } = models.buildChangeRows([solo, web, api, bare, deferred], { result, uriOf });
  assert.deepEqual(rows.map((r) => [r.label, r.ambiguous, r.reachReason, r.scopeNote]), [
    ['solo', false, 'budget', null],
    ['helper', true, null, 'no test within 3 caller level(s)'],
    ['helper', true, null, null],
    ['bare', false, 'the test search did not finish', null],
    ['deferred', false, null, null],
  ], 'only a finished walk gets the scope note; an unknown one always gets a reason');
  assert.equal(rows[1].finding, web);
  assert.equal(rows[1].decorationUri, `uri:/r/web/u.ts#${web.namePos}`);
  assert.deepEqual(decorations.slice(0, 2).map((d) => [d.status, d.tooltip]), [[undefined, `s.ts:${solo.startLine}`], ['modified', `web/u.ts:${web.startLine}`]]);
});

test('deleted rows fall back to the deleted status', () => {
  const deleted = deepFreeze([{ label: 'gone', key: 'k', relPath: 'o.ts', file: '/r/o.ts', namePos: 3 }]);
  const { rows, decorations } = models.buildDeletedRows(deleted, { result: resultOf({ fileStatus: {} }), uriOf });
  assert.deepEqual(rows[0], { type: 'deleted', label: 'gone', key: 'k', relPath: 'o.ts', file: '/r/o.ts', namePos: 3, decorationUri: 'uri:/r/o.ts#3' });
  assert.deepEqual(decorations, [{ uri: 'uri:/r/o.ts#3', status: 'deleted', tooltip: 'gone deleted', tint: false }]);
  assert.equal(models.buildDeletedRows(deleted, { result: resultOf({ fileStatus: { 'o.ts': 'modified' } }), uriOf }).decorations[0].status, 'modified');
});

test('file leaves are sorted by path and decorated only when the path can be made absolute', () => {
  const files = deepFreeze([{ path: 'z/b.md', status: 'added' }, { path: 'a.md', status: 'modified' }]);
  const absolute = models.buildFileLeafRows(files, { absPath: (p) => `/r/${p}`, uriOf });
  assert.deepEqual(absolute.rows.map((r) => [r.label, r.relPath, r.absPath]), [['a.md', 'a.md', '/r/a.md'], ['b.md', 'z/b.md', '/r/z/b.md']]);
  assert.deepEqual(absolute.decorations.map((d) => d.tooltip), ['z/b.md', 'a.md'], 'requested in input order');
  const relative = models.buildFileLeafRows(files, { absPath: null, uriOf });
  assert.deepEqual(relative.decorations, []);
  assert.equal(relative.rows[0].decorationUri, null);
  assert.deepEqual(files.map((f) => f.path), ['z/b.md', 'a.md']);
});

test('excluded callers are dropped only when there is a path mapping', () => {
  const callers = deepFreeze([{ file: '/r/keep.ts' }, { file: '/r/scratch.ts' }]);
  const rel = (f) => f.replace('/r/', '');
  assert.deepEqual(models.dropExcludedCallers(callers, ['scratch.ts'], rel).map((c) => c.file), ['/r/keep.ts']);
  assert.equal(models.dropExcludedCallers(callers, ['scratch.ts'], null), callers);
  assert.equal(models.dropExcludedCallers(callers, [], rel), callers);
  assert.equal(models.dropExcludedCallers(callers, undefined, rel), callers);
});

test('the ancestry of a row is its path plus itself, without duplicates', () => {
  assert.deepEqual(models.collectAncestry({ file: '/r/a.ts', pos: 1 }), ['/r/a.ts#1']);
  const path = deepFreeze(['/r/x.ts#5', '/r/a.ts#1']);
  assert.deepEqual(models.collectAncestry({ file: '/r/a.ts', pos: 1, path }), ['/r/x.ts#5', '/r/a.ts#1']);
  assert.deepEqual(models.collectAncestry({ file: '/r/b.ts', pos: 2, path }), ['/r/x.ts#5', '/r/a.ts#1', '/r/b.ts#2']);
});

test('caller rows: state from the evidence, cycles from the ancestry, sorted by path then label', () => {
  const evidence = (updated, untouched) => ({ updated: Array(updated).fill({}), untouched: Array(untouched).fill({}), unknown: [] });
  const classified = deepFreeze([
    { caller: { file: '/r/z.ts', pos: 1, label: 'zed', sites: 1, callSites: [{ start: 1, end: 2 }] }, callSiteUpdates: evidence(1, 0) },
    { caller: { file: '/r/a.ts', pos: 9, label: 'beta', sites: 2 }, callSiteUpdates: evidence(1, 1) },
    { caller: { file: '/r/a.ts', pos: 3, label: 'alpha', test: true }, callSiteUpdates: evidence(0, 1) },
  ]);
  const ancestry = deepFreeze(['/r/a.ts#3']);
  const { rows, decorations } = models.buildCallerRows(classified, {
    ancestry, reviewParent: 'p', changedKeys: new Set(['/r/a.ts#9']), rel: (f) => f.replace('/r/', ''),
    result: { fileStatus: { 'z.ts': 'added' } }, uriOf,
  });
  assert.deepEqual(rows.map((r) => [r.label, r.callState, r.cycle, r.changed]),
    [['alpha', 'unchanged', true, false], ['beta', 'changed-elsewhere', false, true], ['zed', 'updated-at-call', false, false]]);
  assert.deepEqual(rows[2].callSites, [{ start: 1, end: 2 }]);
  assert.deepEqual(rows[0].callSites, [], 'missing call sites read as none');
  assert.equal(rows[0].reviewParent, 'p');
  assert.deepEqual(rows[0].path, ['/r/a.ts#3']);
  assert.deepEqual(decorations.map((d) => [d.tooltip, d.status]), [['z.ts', 'added'], ['a.ts', undefined], ['a.ts', undefined]], 'requested in answer order');
  const noView = models.buildCallerRows(classified, { ancestry: [], reviewParent: null, changedKeys: new Set(), rel: null, result: null, uriOf });
  assert.equal(noView.rows[0].relPath, '/r/a.ts', 'without a path mapping the file is its own path');
});

test('an incomplete caller list says whether anything was found', () => {
  assert.equal(models.buildIncompleteCallersRow('why', true).label, 'More callers may be missing');
  assert.deepEqual(models.buildIncompleteCallersRow('why', false),
    { type: 'message', icon: 'warning', label: 'Callers could not be loaded', desc: 'refresh to retry', tooltip: 'why' });
});

test('the tree has no row that runs the deferred walk: it is a command on the review row', () => {
  assert.equal(models.buildComputeTestReachRow, undefined);
});

test('a change whose tests were not searched says so in its tooltip words, not in a row or a description', () => {
  const change = { testState: 'not-computed' };
  const local = models.buildChangeRows([{ ...change, file: '/r/a.ts', relPath: 'a.ts', namePos: 1, startLine: 1, label: 'a' }], { result: { testReachComputed: false }, uriOf: (f, p) => `${f}#${p}` }).rows[0];
  assert.match(local.notSearched, /Tests are not searched yet.*Find the tests that cover this review/);
  assert.equal(local.scopeNote, null);
  assert.equal(local.reachReason, null);
  const preview = models.buildChangeRows([{ ...change, file: '/r/a.ts', relPath: 'a.ts', namePos: 1, startLine: 1, label: 'a' }], { result: { testReachComputed: false, tierA: true }, uriOf: (f, p) => `${f}#${p}` }).rows[0];
  assert.match(preview.notSearched, /not searched in a PR preview/);
  const searched = models.buildChangeRows([{ testState: 'uncovered', file: '/r/a.ts', relPath: 'a.ts', namePos: 1, startLine: 1, label: 'a' }], { result: { testReachComputed: true, reachDepth: 2 }, uriOf: (f, p) => `${f}#${p}` }).rows[0];
  assert.equal(searched.notSearched, null);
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
