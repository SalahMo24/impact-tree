// @ts-check
'use strict';
const path = require('path');
const { classifyCallerUpdateState } = require('../../engine/call-sites');
const { viewStateOf } = require('./view-state');
const { callerSearchFailedNow } = require('../../engine/caller-contract');
const { MODE_LABELS, modeLabel } = require('../../engine/mode-labels');

// Row models for the change tree: plain objects describing each row, built from an
// analysis result. Pure: nothing here reads session state, registers a decoration or
// touches the editor. A builder whose rows need a decoration returns it as data, and
// the provider publishes it under its analysis-ownership check.
//
// Rows are also the objects handed to commands and to the review identity, so their
// fields are a contract with those consumers, not just with the renderer.

/** @typedef {{ type: string, label: string, [key: string]: any }} TreeRow */
/**
 * A badge for a row's resource URI. `tint: false` asks for the badge without the label colour.
 * @typedef {{ uri: any, status: string|undefined, tooltip: string, tint?: boolean }} DecorationRequest
 */
/**
 * Maps a file and an optional offset (or a name, for a row with none) to the row's resource URI. Supplied by the
 * provider, which knows whether the result is a PR preview.
 * @typedef {(file: string, pos: number|string|null) => any} ResourceUriOf
 */

// One name per state, used by the Details heading, the legend and the README, so a state
// is called the same thing wherever the reviewer meets it. `levels` is indexed by verdict
// level; a deleted row and an outside row have a level (1 and 4) but a name of their own.
const STATE_NAMES = Object.freeze({
  levels: Object.freeze(['Callers not updated', 'Callers unknown', 'Callers updated', 'Reaches callers', 'No callers']),
  testsLeft: 'Tests not updated',
  deleted: 'Deleted',
  outside: 'Top-level changes',
});

/**
 * How a row's icon is coloured for its verdict level, indexed by level: red when a risky
 * change met a caller that was not updated, amber when the callers cannot be told (and for
 * a deleted symbol), none for the rest. Colour is the tree's only addition to the words,
 * so a level-1 state must never map to none.
 * `fileIcon` replaces `ThemeIcon.File` (which cannot be coloured) in `iconMode: 'file'`.
 * @typedef {{ color: string, fileIcon: string }} IconTone
 * @type {ReadonlyArray<IconTone|null>}
 */
const LEVEL_TONES = Object.freeze([
  Object.freeze({ color: 'list.errorForeground', fileIcon: 'error' }),
  Object.freeze({ color: 'list.warningForeground', fileIcon: 'warning' }),
  null, null, null,
]);

/** The tone of a caller that was edited but not on the call line: it looks handled and is not. */
const CHANGED_ELSEWHERE_TONE = LEVEL_TONES[1];

/**
 * The icon tone of a verdict. A body-only change whose callers could not be found keeps
 * level 3 for ordering, but it is amber: an unknown must never be drawn as fine.
 * @param {Verdict} verdict
 * @returns {IconTone|null}
 */
const toneOf = (verdict) => (verdict.unknown ? LEVEL_TONES[1] : LEVEL_TONES[verdict.level]);

const LEGEND = [
  ['file', 'Icon = file type', 'from your file-icon theme, on file rows whatever impactTree.iconMode says'],
  ['symbol-method', 'Icon = symbol kind', 'method, function, constructor or variable on change rows; impactTree.iconMode = "file" shows the file glyph instead'],
  ['tag', 'Badge M / A / D / R', 'git status against the review base, not HEAD — hover for the word'],
  ['error', 'Red icon — Callers not updated', 'a signature or throw change; review these first'],
  ['warning', 'Amber icon — Check by hand', 'callers unknown, a deleted symbol, or a caller changed but not on the call line'],
  ['pass', 'No colour — Fine', 'callers updated, a body-only change, or nothing calls it'],
  ['edit', 'Pencil icon — your agent says it changed behaviour', 'on a change row, when your agent described it; replaces the symbol icon'],
  ['question', 'Question-mark icon — your agent says it may change behaviour', 'on a change row, when your agent described it'],
  ['add', 'Plus icon — your agent says it is new', 'on a change row, when your agent described it. Same behaviour, a new way: no kind icon'],
  ['layers', 'Layers icon — a card', 'a group of related changes in the By card order; a sparkle is your agent\'s card'],
  ['beaker', 'Beaker icon — test that reaches this code', ''],
  ['issue-reopened', 'Reopened-issue icon — cycle', 'already shown higher up in the tree'],
];

// Three states, because "the symbol changed" and "the call was updated" are different
// questions. A caller edited just above and below the call line is the dangerous case:
// it looks handled and is not.
/** @type {Record<string, { text: string }>} */
const CALL_STATE = {
  'updated-at-call':   { text: 'call updated' },
  'changed-elsewhere': { text: 'changed, but not at the call' },
  unchanged:           { text: 'not changed' },
};

// What a caller row knows about its call sites when the view state cannot classify them.
const NO_SITE_EVIDENCE = { updated: [], untouched: [], unknown: [] };

/**
 * Every surface (tree, Details, review lens) shows `text`; none leads with a glyph.
 * `unknown` marks a body-only verdict whose callers could not be found (level 3, but not fine).
 * `testsLeft` marks a changed signature with tests that were not updated (level 2: not flagged).
 * @typedef {{ level: number, text: string, sentence: string, unknown?: boolean, testsLeft?: boolean }} Verdict
 */

// What the analysis could not say about a caller search, in words a reviewer can act on.
/** @type {Record<string, string>} */
const INCOMPLETE_REASON_TEXT = {
  'referenced-as-value': 'passed around as a value, so the call sites cannot be followed',
  // Go (src/languages/go/editor-extras.js): calls through such an interface are not listed.
  'implements-outside-interface': 'a method that shares an interface with code outside this repository, so calls through that interface are not listed',
};

// The reason of a search that finished within a preview's files (resolver-syntactic.js).
const PR_FILES_ONLY = 'pr-files-only';
/** An incomplete search's reason in a reader's words. @param {string} reason */
const incompleteReasonText = (reason) => (reason === PR_FILES_ONLY ? 'files outside the pull request are not searched' : INCOMPLETE_REASON_TEXT[reason] || reason);

/**
 * Why a caller search could not list the callers, as a clause for a sentence.
 * @param {any} change
 * @returns {string}
 */
function describeUnknownCallers(change) {
  if (change.callerState === 'di') return 'it is built by a DI container, so its callers are not visible';
  const reason = change.callersIncompleteReason;
  if (INCOMPLETE_REASON_TEXT[reason]) return `it is ${INCOMPLETE_REASON_TEXT[reason]}`;
  if (reason === PR_FILES_ONLY) return incompleteReasonText(reason);
  const codes = Array.isArray(change.callersIncompleteCodes) ? change.callersIncompleteCodes : [];
  // An editor-only producer gives no codes yet (`unclassified`): its text is read, until it does.
  const text = typeof reason === 'string' && (codes.length === 0 || codes.includes('unclassified'));
  const syntaxOnly = codes.includes('syntax-only') || (text && / callers from syntax only: /.test(reason));
  const notComputed = !syntaxOnly && (codes.includes('not-computed') || (text && reason.startsWith('not computed:')));
  // No search ran (a member or language whose callers are not searched).
  if (notComputed && typeof reason === 'string') return `its callers are ${reason}`;
  // A syntax-only index (src/languages/<lang>/syntactic-index.js): a scoped search.
  if (syntaxOnly && typeof reason === 'string') return `no caller was found within the scope searched (${reason})`;
  // From engine/unseen-users.js: already a clause.
  if (typeof reason === 'string' && reason.startsWith('used in ')) return `it is ${reason}`;
  // A provider deadline or a server still loading: say what happened, not the command name.
  if (typeof reason === 'string' && /timed out|not ready|outstanding requests/.test(reason)) {
    // Review S1: say what the editor's one retry did, never which server (C# is not TypeScript).
    if (change.callersRetryable !== true) return 'the language server did not answer in time';
    return change.callerRetryPending === true
      ? 'the language server did not answer in time (it is asked again once the server answers)'
      : 'the language server did not answer in time, and no retry got an answer (Refresh asks again)';
  }
  return reason ? `the search reported "${reason}"` : 'the search did not say why';
}

/**
 * Whether the caller search answered: it found callers or finished and found none.
 * `unknown`, `di` and any state a result does not define are not answers.
 * @param {any} change
 * @returns {boolean}
 */
const callersKnown = (change) => change.callerState === 'resolved' || change.callerState === 'none';

/**
 * The verdict of a change that has a risky kind: level 0 when a caller was left alone,
 * 1 when the callers cannot be told, otherwise 2.
 * @param {any} change
 * @param {any[]} risky The non-body kinds.
 * @returns {Verdict}
 */
function classifyRiskyVerdict(change, risky) {
  const n = (change.callers ?? []).length;
  const stale = change.staleCallers;
  const what = `The ${risky.map((k) => k.label).join(', ')}`;
  // Results from before `callersComplete` existed have no such field and read as complete.
  const mayBeMissing = change.callersComplete === false;
  const tests = (change.callers ?? []).filter((/** @type {any} */ c) => c.test);
  const leftTests = tests.filter((/** @type {any} */ c) => c.callState !== 'updated-at-call');
  const left = leftTests.length;
  const testCount = `${left} of ${tests.length} test${tests.length === 1 ? '' : 's'}`;
  const names = leftTests.slice(0, 3).map((/** @type {any} */ c) => c.label).join(', ');
  const detail = `${testCount} ${left === 1 ? 'was' : 'were'} not changed on the call line: ${names}${left > 3 ? ` and ${left - 3} more` : ''}.`;
  // The analysis counts stale production callers only. Use the same group for the denominator.
  if (stale > 0) {
    const production = n - tests.length;
    const of = `${stale} of ${production} caller${production === 1 ? '' : 's'}`;
    const nearby = change.staleChangedElsewhere || 0;
    const status = `${of} not updated${nearby ? ` (${nearby} edited nearby)` : ''}`;
    return { level: 0, text: `${status}${left ? `, ${testCount} not updated` : ''}${mayBeMissing ? ' — more may be missing' : ''}`,
      sentence: `${what}, and ${of} ${stale === 1 ? 'was' : 'were'} not changed on the call line. Check that ${stale === 1 ? 'it still works' : 'they still work'}.${left ? ` ${detail}` : ''}${mayBeMissing ? ' More callers may be missing.' : ''}` };
  }
  const incomplete = mayBeMissing || !callersKnown(change);
  const none = change.callerState === 'none';
  if (left) {
    if (incomplete) {
      return { level: 1, text: `callers unknown, ${testCount} not updated`,
        sentence: `${what}. Among the callers found, ${detail} More callers may be missing: ${describeUnknownCallers(change)}. Check its users by hand.` };
    }
    const only = tests.length === n;
    return { level: 2, testsLeft: true, text: `${only ? '' : 'callers updated, '}${testCount} not updated`,
      sentence: `${what}. ${only ? 'Only tests call it' : 'Every caller outside the tests was updated on the call line'}, and ${detail} Check that ${left === 1 ? 'it still passes' : 'they still pass'}.` };
  }
  if (incomplete) {
    const found = change.callerState === 'resolved';
    return { level: 1, text: change.callerState === 'di' ? 'DI-constructed' : 'callers unknown',
      sentence: `${what}, ${found ? 'and the callers found so far are updated, but more may be missing' : 'but its callers could not be found'}: ${describeUnknownCallers(change)}. Check its users by hand.` };
  }
  return { level: 2, text: none ? 'no callers' : 'all callers updated',
    sentence: `${what}. ${none ? 'Nothing calls it in the code searched.' : 'Every caller was updated on the call line.'}` };
}

/**
 * The verdict of a change whose signature and throws did not change: level 1 when its caller
 * search failed and found nothing (`callerSearchFailedNow`, C7 F1: not while the editor's
 * caller retry is still to ask), 3 when it reaches callers
 * or they are unknown for another reason, 4 when nothing calls it.
 * @param {any} change
 * @returns {Verdict}
 */
function classifyBodyOnlyVerdict(change) {
  const callers = change.callers ?? [];
  const n = callers.length;
  const mayBeMissing = change.callersComplete === false;
  // A failed search is not a quiet "unknown": nothing says the callers still work.
  if (callerSearchFailedNow(change) && n === 0) {
    return { level: 1, text: 'caller search failed', unknown: true,
      sentence: `Only the body changed, but the search for its callers failed: ${describeUnknownCallers(change)}. Refresh to search again, or check its callers by hand.` };
  }
  // A finished search that found nothing is `none`; one that was cut short may have missed callers.
  if (!callersKnown(change) || (mayBeMissing && change.callerState === 'none')) {
    return { level: 3, text: change.callerState === 'di' ? 'DI-constructed' : 'callers unknown', unknown: true,
      sentence: `Only the body changed. Its callers could not be found: ${describeUnknownCallers(change)}.` };
  }
  if (change.callerState === 'none') {
    return { level: 4, text: 'no callers', sentence: 'Only the body changed, and nothing calls it in the code searched.' };
  }
  const untouched = callers.filter((/** @type {any} */ c) => c.callState !== 'updated-at-call').length;
  // The check is about the unchanged callers when there are any, else about the updated ones.
  const check = (/** @type {number} */ count) => (count === 1 ? 'check it still gets the behaviour it relies on' : 'check they still get the behaviour they rely on');
  const which = untouched === 0
    ? `${n === 1 ? 'Its caller was' : `All ${n} callers were`} updated too; ${check(n)}.`
    : `${untouched} of ${n} caller${n === 1 ? '' : 's'} ${untouched === 1 ? 'is' : 'are'} unchanged, which is expected; ${check(untouched)}.`;
  return { level: 3, text: `called from ${n} place${n === 1 ? '' : 's'}`,
    sentence: `Only the body changed: the signature is the same, so callers still compile. ${which}${mayBeMissing ? ' More callers may be missing.' : ''}` };
}

/**
 * What a changed symbol's row leads with. Needs attention (level 0) means a risky
 * change met a caller that was not updated; a risky kind is any kind but `body`, because
 * a body-only edit leaves callers untouched as a matter of course. Levels: 0 breaks
 * callers, 1 risk unknown, 2 risk handled, 3 behaviour reaches callers, 4 quiet.
 * Lower is worse; the level orders a file's rows and the files.
 * @param {any} change A changed symbol from the result.
 * @returns {Verdict} `sentence` is the one-paragraph explanation for the detail panel.
 */
function classifyChangeVerdict(change) {
  const risky = change.kinds.filter((/** @type {any} */ k) => k.id !== 'body');
  return risky.length ? classifyRiskyVerdict(change, risky) : classifyBodyOnlyVerdict(change);
}

/**
 * The verdict of a deleted symbol: always level 1, because the analysis does not search a
 * deleted symbol's former callers and so cannot say that no one still uses it.
 * @returns {Verdict}
 */
const classifyDeletedVerdict = () => ({ level: 1, text: 'deleted',
  sentence: 'This symbol was removed. Its former callers were not searched, so check that nothing still uses it, including dynamic users.' });

/**
 * The verdict of a "Top-level changes" row: always level 4, with its line ranges as text.
 * @param {Array<[number, number]>} ranges The changed line ranges outside every callable.
 * @returns {Verdict}
 */
const classifyOutsideVerdict = (ranges) => ({ level: 4, text: describeOutsideRanges(ranges),
  sentence: 'Changed lines that are not inside any function: imports, constants, type comments and top-level statements. They have no callers, so read them in the diff.' });

/**
 * The verdict of a change row, a deleted row or an outside row.
 * @param {TreeRow} row A row with a `finding`, or of type `deleted` or `outside`.
 * @returns {Verdict}
 */
const classifyRowVerdict = (row) => (row.finding ? classifyChangeVerdict(row.finding)
  : row.type === 'deleted' ? classifyDeletedVerdict() : classifyOutsideVerdict(row.ranges));

/**
 * The worst verdict among `rows`; the first wins a tie.
 * @param {TreeRow[]} rows Non-empty list of change, deleted or outside rows.
 * @returns {Verdict}
 */
const classifyWorstRowVerdict = (rows) => rows.map(classifyRowVerdict).reduce((w, v) => (v.level < w.level ? v : w));

/**
 * The state name of a change, deleted or outside row, for the Details heading.
 * @param {TreeRow} row
 * @param {Verdict} verdict The row's verdict.
 * @returns {string}
 */
const stateNameOf = (row, verdict) => (row.type === 'deleted' ? STATE_NAMES.deleted
  : row.type === 'outside' ? STATE_NAMES.outside
    : verdict.testsLeft ? STATE_NAMES.testsLeft
      : verdict.unknown ? STATE_NAMES.levels[1] : STATE_NAMES.levels[verdict.level]);

/**
 * The git status the result records for a repo-relative path, trying the path with
 * forward slashes when the exact key is absent.
 * @param {any} result
 * @param {string|null|undefined} relPath
 * @returns {string|undefined}
 */
function getFileStatus(result, relPath) {
  const table = result && result.fileStatus;
  if (!table || relPath == null) return undefined;
  if (table[relPath]) return table[relPath];
  const slash = String(relPath).replace(/\\/g, '/');
  return table[slash];
}

/**
 * "Untested" is only true inside the searched scope, so the note says how far it went.
 * @param {{ reachDepth?: number }} result
 * @returns {string}
 */
const buildReachScopeNote = (result) => `no test within ${result.reachDepth ? `${result.reachDepth} caller level(s)` : 'the searched caller levels'}`;

/**
 * The rows for a view with nothing to review yet, or null when a result is shown. An
 * empty array is deliberate: with no children VS Code shows the `viewsWelcome` entry for
 * the state (package.json), which carries the buttons. The state comes from
 * `viewStateOf`, the same function that publishes the welcome screens' context key.
 * Never leaves the view looking idle while prerequisites are still resolving: a user
 * should not have to know that an index is warming.
 * @param {{ phase: string, busy: boolean, state: any, repo?: import('./view-state').RepoStatus }} view
 * @returns {TreeRow[]|null}
 */
function buildPlaceholderRows({ phase, busy, state, repo = 'ok' }) {
  switch (viewStateOf({ repo, phase, busy, state })) {
    case 'idle': case 'noFolder': case 'noGit': case 'noTypeScript': return [];
    case 'busy':
      if (phase === 'checkingOut') {
        return [{ type: 'message', label: 'Checking out…', icon: 'loading~spin', desc: 'the pull request is being checked out into your worktree' }];
      }
      if (phase === 'starting' || phase === 'preparing') {
        return [{ type: 'message', label: 'Preparing…', icon: 'loading~spin',
          desc: 'indexing the workspace — this happens once per window' }];
      }
      return [{ type: 'message', label: 'Analysing…', icon: 'loading~spin',
        desc: 'resolving callers through the language server' }];
    case 'problem': return buildProblemRows(state.problem);
    case 'error': return [{ type: 'message', label: state.error, icon: 'error' }];
    case 'nothingChanged': {
      // Without warnings the welcome screen says it. With them (a mode that fell back, a
      // base that could not be fetched) the warnings must stay visible, so say it as a row.
      const notices = buildNoticeRows(state.result);
      if (!notices.length) return [];
      const mode = modeLabel(state.result.mode);
      return [...notices, { type: 'message', icon: 'info', label: `Nothing changed — ${mode} against ${state.result.base.ref}`,
        desc: 'Switch mode', command: 'impactTree.selectMode' }];
    }
    default: return null;
  }
}


/**
 * The status text for a count of changes that need attention: `1 needs attention`,
 * `3 need attention`.
 * @param {number} n
 * @returns {string}
 */
const attentionCountText = (n) => `${n} ${n === 1 ? 'needs' : 'need'} attention`;

/**
 * The rows for a mode that cannot run because of what the session recorded, each with the
 * action that fixes it. Checkpoint mode needs a commit to diff against.
 * @param {{ kind: 'noCheckpoint'|'checkpointGone', detail?: string }} problem
 * @returns {TreeRow[]}
 */
function buildProblemRows(problem) {
  const setNow = { type: 'message', label: 'Set checkpoint now', icon: 'bookmark',
    desc: 'records the current commit', command: 'impactTree.setCheckpoint' };
  if (problem.kind === 'checkpointGone') {
    return [{ type: 'message', icon: 'history', label: 'The checkpoint is gone',
      desc: 'its commit is no longer in this repository', tooltip: problem.detail }, setNow];
  }
  return [{ type: 'message', icon: 'history', label: 'No checkpoint yet',
    desc: 'Since checkpoint shows what changed after a commit you record' }, setNow];
}

// The Preview's limit in words, shared by the tree's notice row and every change's Details page.
const PREVIEW_LIMITS_NOTE = 'Preview: callers outside this PR and tests are not searched.';

/** What a file row's description says of a file that was not analysed. */
const NOT_ANALYSED_DESC = 'not analysed';

/**
 * The words for a file that was not analysed, as the tooltip and Details give them:
 * `Go: not analysed — <reason>`.
 * @param {{ language: string, reason: string }} notAnalysed An `otherFiles` entry's `notAnalysed`.
 * @returns {string}
 */
const notAnalysedText = (notAnalysed) => `${notAnalysed.language}: ${NOT_ANALYSED_DESC} — ${notAnalysed.reason}`;

/**
 * The Preview's limits in words for a result: `PREVIEW_LIMITS_NOTE`; the languages whose
 * callers are not computed or come from syntax only, in the PR's own files
 * (`result.callersScope`, scope `not-computed` and `pr-files`, each with what it does not
 * resolve); and, when
 * the pull request has files of a language the Preview cannot analyse, which those are.
 * @param {any} result
 * @returns {string}
 */
function previewLimitsNote(result) {
  const languages = [...new Set((result.otherFiles || []).map((/** @type {any} */ f) => f.notAnalysed && f.notAnalysed.language).filter(Boolean))];
  /** @type {Array<{ language: string, scope: string, unresolved?: string }>} */
  const scopes = result.callersScope || [];
  const textOnly = scopes.filter((s) => s.scope === 'not-computed').map((s) => s.language);
  // Languages whose syntax-only search leaves the same things unresolved share one sentence.
  /** @type {Map<string, string[]>} */
  const syntaxOnly = new Map();
  for (const s of scopes.filter((x) => x.scope === 'pr-files')) {
    const unresolved = s.unresolved || 'untyped receivers and dynamic calls';
    syntaxOnly.set(unresolved, [...(syntaxOnly.get(unresolved) || []), s.language]);
  }
  const parts = [PREVIEW_LIMITS_NOTE];
  if (textOnly.length) parts.push(`${textOnly.join(', ')} callers are not computed (changed functions and kinds only); check out the PR to find them in the editor.`);
  for (const [unresolved, names] of syntaxOnly) parts.push(`${names.join(', ')} callers are from syntax only, in the PR's own files: ${unresolved} are not resolved; check out the PR to find them all in the editor.`);
  if (languages.length) parts.push(`${languages.join(', ')} files are not analysed; check out the PR to analyse them in the editor.`);
  return parts.join(' ');
}

/**
 * The rows above the changed files: the progress row while callers resolve, then the
 * notices (`notice` set): the preview's limits, one per analysis warning and per component
 * that could not be analysed.
 * @param {any} r The result.
 * @returns {TreeRow[]}
 */
function buildNoticeRows(r) {
  /** @type {TreeRow[]} */
  const rows = [];
  if (r.callersPending) rows.push({ type: 'message', label: 'Resolving callers…', icon: 'loading~spin',
    desc: 'changed files are ready to review', tooltip: 'Caller analysis is still running. Empty caller lists are not final results.' });
  // Tier A cannot see a caller in a file the PR does not touch. Presenting a truncated
  // tree as if it were complete is the one failure mode that would make this feature
  // worse than useless, so it is stated on the face of it.
  if (r.tierA) {
    rows.push({
      type: 'message', icon: 'eye', notice: 'preview',
      label: `Preview — PR files only (${r.changedFileCount} file(s))`,
      desc: previewLimitsNote(r),
      tooltip: 'Built from the pull request\'s own files via the GitHub API.\n'
        + 'Your worktree was not touched.\n\n'
        + 'Any caller living in a file this PR does not change is invisible here.\n'
        + 'Use "Check out and analyse" on the PR for the complete tree.',
    });
  }
  // `notice` rows (the preview's limits, warnings, components not analysed) go in the
  // review's host row hover (review-sidebar.js), not in the tree among the files. Only
  // "Resolving callers…" stays a row: it is progress, and it goes when the work does.
  for (const w of r.warnings) rows.push({ type: 'message', label: w, icon: 'warning', notice: 'warning' });
  for (const u of r.unanalysable) {
    rows.push({ type: 'message', icon: 'circle-slash', notice: 'unanalysable',
      label: `${u.count} file(s) in '${u.component}' not analysed`, desc: 'see analysis warning' });
  }
  return rows;
}

/**
 * What a change's row says about tests reaching it, beyond its tests row: why the walk is
 * unknown, how far a walk that found no test went, or that no walk ran. A walk that failed
 * or was cut short proves nothing, so it never reads as untested. `notSearched` is the
 * words for a change whose tests were not looked for (a PR preview, or before test reach
 * is computed); they go in the row's tooltip only. It is never an answer of "no test".
 * @param {any} change
 * @param {any} result
 * @returns {{ reachReason: string|null, scopeNote: string|null, notSearched: string|null }}
 */
function describeTestReach(change, result) {
  if (!result.testReachComputed) return { reachReason: null, scopeNote: null, notSearched: describeTestsNotSearched(result) };
  return {
    reachReason: change.testState === 'unknown' ? change.testReachIncompleteReason || 'the test search did not finish' : null,
    scopeNote: change.testState === 'uncovered' ? buildReachScopeNote(result) : null,
    notSearched: null,
  };
}

/**
 * Why a change's tests were not searched, for its hover. A PR preview reads only the pull
 * request's own files, so it cannot be asked to; a local review runs the walk on demand,
 * from the review's row.
 * @param {any} result
 * @returns {string}
 */
const describeTestsNotSearched = (result) => (result.tierA
  ? 'Tests are not searched in a PR preview. A preview reads only the pull request\'s own files; check out the PR to see which tests reach this change.'
  : 'Tests are not searched yet: it searches the callers again, on demand. Use "Find the tests that cover this review" on the review\'s row.');

/**
 * One row per changed symbol, with the decoration each should carry. `ambiguous` marks a
 * label that more than one changed symbol shares, so the row can name its component;
 * `reachReason` and `scopeNote` are from `describeTestReach`.
 * @param {any[]} changes Changed symbols, in display order.
 * @param {{ result: any, uriOf: ResourceUriOf }} opts
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildChangeRows(changes, { result, uriOf }) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  for (const c of result.allChanged || []) seen.set(c.label, (seen.get(c.label) || 0) + 1);
  /** @type {DecorationRequest[]} */
  const decorations = [];
  const rows = changes.map((c) => {
    const uri = uriOf(c.file, c.namePos);
    decorations.push({ uri, status: getFileStatus(result, c.relPath), tooltip: `${c.relPath}:${c.startLine}`, tint: false });
    return {
      type: 'finding', label: c.label, finding: c, file: c.file, pos: c.namePos, score: c.score,
      ambiguous: (seen.get(c.label) || 0) > 1, decorationUri: uri, ...describeTestReach(c, result),
    };
  });
  return { rows, decorations };
}

/**
 * The changed lines of a "Top-level changes" row in words: `lines 1–4, 22`, and for a pure
 * deletion, the gap marker `N - 0.5`, `deleted before line N`.
 * Every range is named: the row is the only place these lines are listed, so none is
 * summarised away.
 * @param {Array<[number, number]>} ranges
 * @returns {string}
 */
function describeOutsideRanges(ranges) {
  const lines = ranges.filter(([lo]) => Number.isInteger(lo)).map(([lo, hi]) => (lo === hi ? `${lo}` : `${lo}–${hi}`));
  const deletions = ranges.filter(([lo]) => !Number.isInteger(lo)).map(([lo]) => `deleted before line ${Math.ceil(lo)}`);
  const noun = lines.length === 1 && !lines[0].includes('–') ? 'line' : 'lines';
  return [...(lines.length ? [`${noun} ${lines.join(', ')}`] : []), ...deletions].join(', ');
}

/**
 * One "Top-level changes" row per file whose changed lines include some outside every
 * callable, with the decoration it should carry. It has no callers and no expansion.
 * @param {any[]} outside `result.outside`.
 * @param {{ result: any, uriOf: ResourceUriOf }} opts
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildOutsideRows(outside, { result, uriOf }) {
  /** @type {DecorationRequest[]} */
  const decorations = [];
  const rows = outside.map((o) => {
    // Its own fragment: the file row decorates the bare file URI with the colour, and two
    // decorations on one URI would overwrite each other.
    const uri = uriOf(o.file, 'outside');
    const status = getFileStatus(result, o.relPath);
    decorations.push({ uri, status, tooltip: o.relPath, tint: false });
    return {
      type: 'outside', label: 'Top-level changes', file: o.file, relPath: o.relPath, ranges: o.ranges,
      status, desc: describeOutsideRanges(o.ranges), decorationUri: uri,
    };
  });
  return { rows, decorations };
}

/**
 * Rows for symbols deleted by the change.
 * @param {any[]} deleted
 * @param {{ result: any, uriOf: ResourceUriOf }} opts
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildDeletedRows(deleted, { result, uriOf }) {
  /** @type {DecorationRequest[]} */
  const decorations = [];
  const rows = deleted.map((d) => {
    const uri = uriOf(d.file, d.namePos);
    decorations.push({ uri, status: getFileStatus(result, d.relPath) || 'deleted', tooltip: `${d.label} deleted`, tint: false });
    return { type: 'deleted', label: d.label, key: d.key, relPath: d.relPath, file: d.file, namePos: d.namePos, decorationUri: uri };
  });
  return { rows, decorations };
}

/**
 * One row per changed file that has no call graph, sorted by path. A row has a resource
 * URI, and so a decoration, only when the path can be made absolute.
 * A file that was not analysed (`notAnalysed: { language, reason }`) says so on its row and
 * decoration: it is not a file with nothing to find.
 * @param {Array<{ path: string, status: string, notAnalysed?: { language: string, reason: string } }>} files
 * @param {{ absPath?: ((relPath: string) => string)|null, uriOf: ResourceUriOf }} opts
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildFileLeafRows(files, { absPath, uriOf }) {
  /** @type {DecorationRequest[]} */
  const decorations = [];
  const rows = files.map((f) => {
    const abs = absPath ? absPath(f.path) : null;
    const uri = abs ? uriOf(abs, null) : null;
    if (uri) decorations.push({ uri, status: f.status, tooltip: f.notAnalysed ? `${f.path}\n${notAnalysedText(f.notAnalysed)}` : f.path });
    return {
      type: 'file', label: path.basename(f.path), relPath: f.path, status: f.status,
      absPath: abs, decorationUri: uri,
      ...(f.notAnalysed ? { notAnalysed: f.notAnalysed } : {}),
    };
  }).sort((a, b) => a.relPath.localeCompare(b.relPath));
  return { rows, decorations };
}

/**
 * The callers a review shows: those in paths the review excludes (untracked files in a
 * committed review) are dropped. Without a path mapping nothing is dropped.
 * @param {any[]} callers
 * @param {string[]|undefined} excludedPaths Repo-relative paths.
 * @param {((file: string) => string)|null|undefined} rel
 * @returns {any[]}
 */
function dropExcludedCallers(callers, excludedPaths, rel) {
  const excluded = new Set(excludedPaths || []);
  if (!excluded.size || !rel) return callers;
  return callers.filter((c) => !excluded.has(rel(c.file)));
}

/**
 * The positions on the way from the top of the tree to an expanded row's callers,
 * including the row itself, as `file#pos`; a caller already on it is a cycle.
 * @param {TreeRow} row
 * @returns {string[]}
 */
function collectAncestry(row) {
  const seen = new Set(row.path || []);
  seen.add(`${row.file}#${row.pos}`);
  return [...seen];
}

/**
 * One row per caller of an expanded row, sorted by path then label, with their
 * decorations. Call-site evidence is supplied: classifying it can read the disk.
 * @param {Array<{ caller: any, callSiteUpdates: { updated: object[], untouched: object[], unknown: object[] } }>} classified
 * @param {{
 *   ancestry: string[], reviewParent: string|null, changedKeys: Set<string>,
 *   rel: ((file: string) => string)|null, result: any, uriOf: ResourceUriOf,
 * }} opts `rel` is null when there is no view state; the file is then its own path.
 * @returns {{ rows: TreeRow[], decorations: DecorationRequest[] }}
 */
function buildCallerRows(classified, { ancestry, reviewParent, changedKeys, rel, result, uriOf }) {
  /** @type {DecorationRequest[]} */
  const decorations = [];
  const rows = classified.map(({ caller: c, callSiteUpdates }) => {
    const symChanged = changedKeys.has(`${c.file}#${c.pos}`);
    const callState = classifyCallerUpdateState({ callSiteUpdates, callerChanged: symChanged });
    const relPath = rel ? rel(c.file) : c.file;
    const uri = uriOf(c.file, c.pos);
    decorations.push({ uri, status: getFileStatus(result, relPath), tooltip: relPath, tint: false });
    return {
      type: 'caller', reviewParent, label: c.label, file: c.file, pos: c.pos, test: c.test,
      callSites: c.callSites || [], sites: c.sites,
      // Reached through an interface or an override (C-D5): a may-call, said on the row.
      ...(c.via && c.text ? { via: c.via, viaText: c.text } : {}),
      relPath, changed: symChanged, callState, callSiteUpdates, decorationUri: uri,
      cycle: ancestry.includes(`${c.file}#${c.pos}`),
      path: [...ancestry],
    };
  });
  rows.sort((a, b) => (a.relPath || '').localeCompare(b.relPath || '') || a.label.localeCompare(b.label));
  return { rows, decorations };
}

/**
 * The row closing a caller list whose query failed or did not finish: such a list must
 * not look like a symbol nobody calls.
 * @param {string} reason Why the list is incomplete.
 * @param {boolean} hasCallers Whether any caller rows precede it.
 * @returns {TreeRow}
 */
const buildIncompleteCallersRow = (reason, hasCallers) => ({
  type: 'message', icon: 'warning',
  // A refresh cannot expand a preview beyond the PR's files.
  label: hasCallers ? 'More callers may be missing' : reason === PR_FILES_ONLY ? 'No callers found in the files searched' : 'Callers could not be loaded',
  desc: incompleteReasonText(reason) === reason ? 'refresh to retry' : incompleteReasonText(reason), tooltip: incompleteReasonText(reason),
});

module.exports = {
  LEGEND, CALL_STATE, NO_SITE_EVIDENCE, STATE_NAMES, LEVEL_TONES, CHANGED_ELSEWHERE_TONE, toneOf, stateNameOf,
  classifyChangeVerdict, classifyDeletedVerdict, classifyOutsideVerdict, classifyRowVerdict, classifyWorstRowVerdict, getFileStatus,
  buildReachScopeNote, buildPlaceholderRows, buildNoticeRows, PREVIEW_LIMITS_NOTE, previewLimitsNote, NOT_ANALYSED_DESC, notAnalysedText, MODE_LABELS, attentionCountText,
  buildChangeRows, buildDeletedRows, buildFileLeafRows, buildOutsideRows, describeOutsideRanges,
  dropExcludedCallers, collectAncestry, buildCallerRows,
  buildIncompleteCallersRow, incompleteReasonText,
};
