// @ts-check
'use strict';
// Golden scenarios of what the rows of the review tree say (SPEC.md). Rows are data;
// review-tree.golden.test.js runs them. A row only reads, so the rows of one review share its window.
//
// review  the review it reads (reviews.js)
// under   the row the tree is read below; the whole tree when absent
// tree    every row there, in order: indented by depth, `colour name | words`, ` v` when it starts open
// rows    only these rows, by name: words anywhere in the row's line
// hover   by row: words its hover holds (`has`), words it must not (`lacks`), its status `letter`, and
//         whether its name is `tinted` with the status colour
// opens   by row: what a click on it shows (path, side, line), and the titles in its menu

const { matches } = require('../harness/expect');

/** @typedef {{ has?: string[], lacks?: string[], letter?: string|null, tinted?: boolean }} Hover */
/** @typedef {{ id: string, req: string, name: string, review: string, under?: string, tree?: any[], rows?: Record<string, any>, hover?: Record<string, Hover>, opens?: Record<string, any> }} Row */

const RED = 'red ', AMBER = 'amber ';
const CANNOT = '  Callers could not be loaded | refresh to retry';
const PASSED = 'passed around as a value, so the call sites cannot be followed';
const VALUE_ONLY = `  Callers could not be loaded | ${PASSED}`, ALSO_VALUE = `  More callers may be missing | ${PASSED}`;
const MORE = '  More callers may be missing | refresh to retry', NO_TESTS = matches(/^ {2}Test reach unknown \| /);
/** What a preview says below the callers it found. */
const OUTSIDE = 'More callers may be missing | files outside the pull request are not searched';
const M = (/** @type {number} */ n) => `m${String(n).padStart(2, '0')}`;
/** A place in the diff of the review; the menu of a change (its button and its entry) and of a call. */
const at = (/** @type {string} */ path, /** @type {number} */ line) => ({ path, side: 'RIGHT', line });
const CHANGE = ['Show callers', 'Show callers'], CALL = ['Comment on this call'];

/** @type {Row[]} */
const scenarios = [
  // ---- verdicts: the signature or the errors changed
  { id: 'VER-01', req: 'R-VER-1', name: 'a changed signature counts the callers left alone, worst first', review: 'SIGNATURES', under: 'api.ts', tree: [
    `${RED}one | 1 of 1 caller not updated`, '  o1 | not changed · uses.ts',
    `${RED}some | 2 of 3 callers not updated`, '  uses.ts | not changed · 3 callers · 3 call sites', '    s1 | call updated · uses.ts', '    s2 | not changed · uses.ts', '    s3 | not changed · uses.ts',
    `${RED}near | 1 of 1 caller not updated (1 edited nearby)`, `  ${AMBER}n1 | changed, but not at the call · uses.ts`,
    `${RED}valueStale | 1 of 1 caller not updated`, '  v2 | not changed · uses.ts',
    `${RED}thrower | 1 of 1 caller not updated`, '  t1 | not changed · uses.ts',
    `${RED}half | 1 of 1 caller not updated (1 edited nearby)`, `  ${AMBER}hf | changed, but not at the call · uses.ts · 2 call sites`,
    `${AMBER}value | callers unknown`, VALUE_ONLY,
    `${AMBER}valueCalled | callers unknown`, '  v1 | call updated · uses.ts', ALSO_VALUE,
    'none | no callers',
    'handled | all callers updated', '  h1 | call updated · uses.ts'] },
  { id: 'VER-02', req: 'R-VER-1', name: 'the hover names what changed, both signatures and the callers to check', review: 'SIGNATURES', hover: {
    some: { has: ['required parameter changed', '2 of 3 callers were not changed on the call line', 'they still work', 'base: `(n: number) => number`', 'head: `(n: number, to: number) => number`', '- s2', '- s3', 'src/api.ts:10'], lacks: ['- s1', 'edited —'] },
    one: { has: ['1 of 1 caller was not changed', 'it still works', '- o1'] },
    near: { has: ['- n1', '1 of them were edited'] } } },
  { id: 'VER-03', req: 'R-VER-1', name: 'a new error counts as a change callers must handle', review: 'SIGNATURES', hover: { thrower: { has: ['new throw', "throw `new RangeError('negative')`", '- t1'], lacks: ['base:', 'head:'] } } },
  { id: 'VER-04', req: 'R-VER-2', name: 'a changed signature whose callers all moved, or that has none, is not flagged and says why', review: 'SIGNATURES', hover: {
    handled: { has: ['Every caller was updated on the call line'], lacks: ['not updated'] }, none: { has: ['Nothing calls it in the code searched'], lacks: ['Every caller'] } } },
  { id: 'VER-05', req: 'R-VER-3', name: 'a function passed around as a value has unknown callers, and the hover says why', review: 'SIGNATURES', hover: { value: { has: ['its callers could not be found', 'passed around as a value', 'by hand'], lacks: ['Nothing calls it'] } } },
  { id: 'VER-06', req: 'R-VER-3', name: 'a class a container builds has unknown callers', review: 'CONTAINER', under: 'service.ts', tree: [`${AMBER}constructor | DI-constructed`], hover: { constructor: { has: ['built by a DI container', 'by hand'] } } },
  { id: 'VER-07', req: 'R-VER-3', name: 'a failing language server never reads as "no callers"', review: 'FAILING', under: 'api.ts',
    tree: [`${AMBER}sign | callers unknown`, CANNOT, `${AMBER}left | deleted`, `${AMBER}body | callers unknown`, CANNOT],
    hover: { sign: { has: ['its callers could not be found', 'the server fails'], lacks: ['Nothing calls it'] }, body: { has: ['Only the body changed', 'could not be found', 'the server fails'], lacks: ['nothing calls it'] } } },
  { id: 'VER-17', req: 'R-VER-9', name: 'every caller moved, but the function is also handed on: others may call it, so the row is amber', review: 'VALUES', rows: {
    'api.ts': matches(/^api\.ts \| 4 need attention/), handed: `${AMBER}handed | callers unknown`, wrapped: `${AMBER}wrapped | callers unknown`, bound: `${AMBER}bound | callers unknown`, picked: `${AMBER}picked | callers unknown` }, hover: {
    handed: { has: ['the callers found so far are updated, but more may be missing', PASSED, 'by hand'], lacks: ['Every caller'] } } },
  { id: 'VER-18', req: 'R-VER-9', name: 'naming it in a type, a check, a comment, a tag or an export hands it to nobody', review: 'VALUES', rows: {
    typed: 'typed | all callers updated', checked: 'checked | all callers updated', linked: 'linked | all callers updated', passedOn: 'passedOn | all callers updated',
    Card: 'Card | all callers updated', common: 'common | all callers updated' } },
  { id: 'VER-19', req: 'R-CAL-2', name: 'tests that were not updated are said, counted apart, and flag nothing', review: 'TESTED', rows: {
    'Nothing to flag': 'Nothing to flag | every caller updated, or a body-only change; some tests were not updated',
    tested: 'tested | 1 of 1 test not updated', half: 'half | 1 of 2 tests not updated', moved: 'moved | all callers updated', both: 'both | callers updated, 1 of 1 test not updated' }, hover: {
    tested: { has: ['Only tests call it, and 1 of 1 test was not changed on the call line', 'it still passes'], lacks: ['Every caller'] },
    both: { has: ['Every caller outside the tests was updated', '1 of 1 test was not changed'], lacks: ['Only tests'] }, half: { has: ['1 of 2 tests', 'line: t3.'] }, moved: { has: ['Every caller was updated on the call line'] } } },
  { id: 'VER-20', req: 'R-VER-9', name: 'fallbacks in dynamic imports and require calls are value uses', review: 'MIXED',
    rows: { fallback: 'amber fallback | callers unknown', backup: 'amber backup | callers unknown' } },
  { id: 'VER-21', req: 'R-CAL-2', name: 'incomplete coverage still reports the untouched test', review: 'MIXED',
    rows: { mixed: matches(/^amber mixed .*1 of 1 test not updated/) },
    hover: { mixed: { has: ['untouched', PASSED], lacks: ['callers found so far are updated'] } } },
  { id: 'VER-22', req: 'R-CAL-2', name: 'a preview counts the unchanged test among those it found', review: 'TESTED_PULL',
    rows: { half: matches(/^amber half .*1 of 2 tests not updated/) },
    hover: { half: { has: ['t3', 'files outside the pull request'], lacks: ['callers found so far are updated'] } } },
  { id: 'VER-23', req: 'R-VER-9', name: 'a callback in a test can hide a call too', review: 'MIXED',
    rows: { viaTest: 'amber viaTest | callers unknown' } },
  // ---- verdicts: only the inside changed
  { id: 'VER-08', req: 'R-VER-4', name: 'a change inside a function counts its callers and is not flagged for them', review: 'BODIES', under: 'api.ts', tree: [
    `${AMBER}unused | callers unknown`, VALUE_ONLY,
    'single | called from 1 place', '  one | not changed · uses.ts',
    'both | called from 2 places', '  uses.ts | call updated · 2 callers · 2 call sites', '    b1 | call updated · uses.ts', '    b2 | call updated · uses.ts',
    'mixed | called from 2 places', '  uses.ts | not changed · 2 callers · 2 call sites', '    m1 | call updated · uses.ts', '    m2 | not changed · uses.ts',
    `${AMBER}value | callers unknown`, VALUE_ONLY,
    'valueCalled | called from 1 place', '  c1 | not changed · uses.ts'] },
  { id: 'VER-09', req: 'R-VER-4', name: 'its hover says how many callers did not change, and that this is expected', review: 'BODIES', hover: {
    single: { has: ['Only the body changed', '1 of 1 caller is unchanged, which is expected'] }, mixed: { has: ['1 of 2 callers is unchanged'] },
    both: { has: ['All 2 callers were updated too'], lacks: ['unchanged'] }, value: { has: ['Only the body changed', 'passed around as a value'] } } },
  { id: 'VER-10', req: 'R-VER-4', name: 'a function nothing calls says so', review: 'ORDER', hover: { quiet: { has: ['Only the body changed, and nothing calls it in the code searched'] } } },
  { id: 'VER-11', req: 'R-VER-5', name: 'a removed function is flagged: nobody looked for who used it', review: 'ORDER', rows: { removed: `${AMBER}removed | deleted` }, hover: { removed: { has: ['was removed', 'were not searched', 'src/all.ts'] } } },
  { id: 'VER-12', req: 'R-VER-6', name: 'when more callers may exist, the callers found never make a row look better than unknown', review: 'CUT', under: 'service.ts', tree: [
    `${RED}drop | 1 of 1 caller not updated — more may be missing · tests ?`, '  User.drops | not changed · user.ts', MORE, NO_TESTS,
    `${AMBER}find | callers unknown · tests ?`, '  User.known | call updated · user.ts', MORE, NO_TESTS,
    'read | called from 1 place · tests ?', '  User.reads | not changed · user.ts', MORE, NO_TESTS],
    hover: { find: { has: ['the callers found so far are updated, but more may be missing', '1 call(s) named find', 'by hand'], lacks: ['Every caller'] }, drop: { has: ['1 of 1 caller was not changed', 'More callers may be missing'] }, read: { has: ['Only the body changed', 'More callers may be missing'] } } },
  { id: 'VER-13', req: 'R-VER-6', name: 'the flagged count of the file includes a change whose callers may be missing', review: 'CUT', rows: { 'service.ts': 'service.ts | 2 need attention · 0/3 v' } },
  { id: 'VER-14', req: 'R-VER-7', name: 'every kind of change to what a function takes, returns or throws is named; a new parameter name or message is none', review: 'KINDS', under: 'k.ts', tree: [
    ...[['rest', '+optional param'], ['opt', '+optional param'], ['req', 'required param'], ['loosened', 'param optional'], ['tightened', 'required param'], ['removed', '-param'], ['typed', 'param type'], ['returns', 'return type'], ['sync', 'async'],
      ['middle', 'required param'], ['retyped', 'new throw'], ['both', 'required param, new throw'], ['another', 'new throw']].map(([f, kind]) => `${f} | no callers · ${kind}`), 'renamed | no callers', 'reworded | no callers'],
    hover: { rest: { has: ['optional parameter added'], lacks: ['fail loudly'] }, typed: { has: ['parameter type changed', 'base: `(n: number) => number`', 'head: `(n: 1) => number`'] }, reworded: { has: ['Only the body changed'], lacks: ['throw `'] }, retyped: { has: ["throw `new TypeError('old')`"] }, another: { has: ["throw `new Error('b')`", "throw `new Error('c')`"] } } },
  ...[['VER-15', 'SHAPES', ''], ['VER-16', 'SHAPES_PULL', ' · tests ?']].map(([id, review, tests]) => ({ id, req: 'R-VER-8', name: `a function inside a method, a field and a constant have callers as any function${tests && ', in a preview too'}`, review, under: 's.ts',
    tree: [['helper | in Host.run', 'Host.run'], ['field | in Host', 'Host.useField'], ['arrow', 'usesArrow']].flatMap(([row, caller]) => [`${RED}${row}${row === 'arrow' ? ' |' : ' ·'} 1 of 1 caller not updated${tests && ` — more may be missing${tests}`}`, `  ${caller} | not changed · s.ts`, ...(tests ? [`  ${OUTSIDE}`, NO_TESTS] : [])])
      .concat([matches(/^amber default \| callers unknown/), tests ? '  No callers found in the files searched | files outside the pull request are not searched' : VALUE_ONLY, ...(tests ? [NO_TESTS] : [])]) })),
  // ---- order
  { id: 'ORD-04', req: 'R-ORD-2', name: 'worse beats more flagged, more flagged beats larger, larger beats the alphabet', review: 'RANK', under: 'Uncommitted (agent)', tree: [
    'z | 6 need attention v',
    '  red | 1 needs attention v', '    d.ts | 1 needs attention · 0/1 v', `      ${RED}d1 | 1 of 1 caller not updated`, '        d1u | not changed · d.ts',
    '  one | 3 need attention', '    a.ts | 3 need attention · 0/3', ...['a1', 'a2', 'a3'].map((f) => `      ${AMBER}${f} | deleted`),
    '  two | 2 need attention', ...['b', 'c'].flatMap((f) => [`    ${f}.ts | 1 needs attention · 0/3`, `      ${AMBER}${f}1 | deleted`, `      ${f}1x | no callers`, `      ${f}1y | no callers`]),
    'q', '  called.ts | 0/1', '    g4 | called from 1 place', '      g4u | not changed · called.ts', '  big.ts | 0/2', '    g1 | no callers', '    g2 | no callers', '  a.ts | 0/1', '    g3 | no callers'] },
  { id: 'ORD-01', req: 'R-ORD-1', name: 'the changes of a file go worst first, then by line, top-level lines last', review: 'ORDER', under: 'all.ts', tree: [
    `${RED}stale | 1 of 1 caller not updated`, '  user | not changed · all.ts', `${AMBER}removed | deleted`,
    'handled | all callers updated', '  user2 | call updated · all.ts', 'called | called from 1 place', '  user | not changed · all.ts',
    'quiet | no callers', 'user2 | no callers', 'quiet2 | no callers', 'Top-level changes | line 1'], hover: { 'Top-level changes': { has: ['src/all.ts', 'line 1', 'in no function'] } } },
  { id: 'ORD-02', req: 'R-ORD-2', name: 'folders and files go worst first, then by how much is flagged, by size and by path; the first file is open', review: 'FILES', under: 'Uncommitted (agent)', tree: [
    'src | 3 need attention v',
    '  deep | 1 needs attention v',
    '    er | 1 needs attention v',
    '      risky.ts | 1 needs attention · 0/1 v', `        ${RED}risky | 1 of 1 caller not updated`, '          uses | not changed · risky.ts',
    '      calm.ts | 0/1', '        calm | no callers',
    '    top.ts',
    '  gone.ts | 2 need attention · 0/2', `    ${AMBER}gone1 | deleted`, `    ${AMBER}gone2 | deleted`,
    '  quiet',
    '    two.ts | 0/2', '      q1 | no callers', '      q2 | no callers',
    '    an.ts | 0/1', '      q4 | no callers', '    one.ts | 0/1', '      q3 | no callers',
    'tool | 1 needs attention', `  ${AMBER}main.go | not analysed`, '  main.kt | Kotlin · not analysed yet',
    'docs/guide', '  a.md', '  b.md',
    'a/very/long/way/down/to/the/last/folder/of/all', '  file.md',
    'new', '  name.md', 'odd', '  a```b.md', 'old', '  name.md',
    'README.md'] },
  { id: 'ORD-03', req: 'R-ORD-1', name: 'every changed place outside functions is named, a removal by where it was', review: 'TOPLEVEL', under: 'l.ts', tree: ['f | no callers', 'Top-level changes | lines 1–2, 4, deleted before line 11'] },
  // ---- files and folders
  { id: 'FIL-01', req: 'R-FIL-1', name: 'a folder says in its hover what it holds', review: 'FILES', hover: { src: { has: ['src/', '7 files', '9 changes', '3 need attention', '0 marked reviewed'], letter: null }, 'docs/guide': { has: ['docs/guide/', '2 files', '2 changes', '0 need attention'] } } },
  { id: 'FIL-02', req: 'R-FIL-2', name: 'a file shows its status, its path and what is in it', review: 'FILES', hover: {
    'risky.ts': { has: ['src/', 'deep/', 'er/', 'risky.ts', 'modified', '1 change, 1 needs attention, 0 marked reviewed'], letter: 'M', tinted: true },
    'gone.ts': { has: ['deleted', '2 changes, 2 need attention'], letter: 'D', tinted: true }, 'new > name.md': { has: ['added'], letter: 'A', tinted: true }, 'b.md': { has: ['deleted'], letter: 'D' } } },
  { id: 'FIL-03', req: 'R-FIL-2', name: 'a change shows the status letter without the colour of a file', review: 'FILES', hover: { risky: { letter: 'M', tinted: false }, gone1: { letter: 'D', tinted: false }, 'risky > uses': { letter: 'M', tinted: false } } },
  { id: 'FIL-04', req: 'R-FIL-2', name: 'a renamed file of a pull request shows as renamed, under its new name', review: 'PREVIEW', hover: { 'new > name.md': { has: ['renamed'], letter: 'R', tinted: true }, 'gone.md': { has: ['deleted'], letter: 'D' } } },
  { id: 'FIL-08', req: 'R-FIL-2', name: 'code files added or deleted in a pull request show it, and so do their functions', review: 'PARTIAL', rows: { bye: `${AMBER}bye | deleted` },
    hover: { 'bye.ts': { has: ['deleted', '1 change, 1 needs attention'], letter: 'D', tinted: true }, bye: { letter: 'D', tinted: false }, 'hello.ts': { has: ['added'], letter: 'A', tinted: true }, hello: { letter: 'A', tinted: false } } },
  { id: 'FIL-05', req: 'R-FIL-2', name: 'a long path is shortened in the picture and given whole beside it; odd names stay text', review: 'FILES', hover: {
    'file.md': { has: ['a/', '…', 'all/', '`a/very/long/way/down/to/the/last/folder/of/all/file.md`'] }, 'a```b.md': { has: ['````\nodd/\n└─ a```b.md\n````'], lacks: ['…'] } } },
  { id: 'FIL-06', req: 'R-FIL-3', name: 'a file that could not be analysed is flagged with the reason; one of a language not covered is named and is not', review: 'FILES', hover: {
    'main.go': { has: ['Go: not analysed', 'Install the Go extension', 'by hand'], letter: 'A' }, 'main.kt': { has: ['Kotlin files are not analysed yet'], letter: 'A' }, 'a.md': { has: ['without analysed code'], lacks: ['not analysed'] } } },
  { id: 'FIL-07', req: 'R-FIL-3', name: 'a file where only lines outside functions changed is one row', review: 'FILES', under: 'top.ts', tree: [], hover: { 'top.ts': { has: ['read the diff'], letter: 'M', tinted: true } } },
  // ---- names
  { id: 'NAM-01', req: 'R-NAM-1', name: 'a name says what it belongs to only where that tells rows apart', review: 'NAMES', under: 'src', tree: [
    'removed.ts | 1 needs attention · 0/2 v', `  ${AMBER}run | in D · deleted`, '  beside | no callers',
    'nested.ts | 0/1', '  inner | called from 1 place', '    outer | not changed · nested.ts',
    'mixed.ts | 0/2', '  run | in C · no callers', '  free | no callers',
    'one.ts | 0/2', '  run | no callers', '  stop | no callers',
    'two.ts | 0/2', '  run | in A · no callers', '  run | in B · no callers'] },
  { id: 'NAM-02', req: 'R-NAM-1', name: 'the hover always has the whole name', review: 'NAMES', hover: { 'one.ts > run': { has: ['Only.run'] }, inner: { has: ['outer.inner'] }, 'removed.ts > run': { has: ['D.run'] } } },
  { id: 'NAM-03', req: 'R-NAM-1', name: 'the same function in two projects names the project', review: 'NAMES', under: 'packages', tree: [
    'x/src', '  k.ts | 0/1', '    run ‹packages/x› | in K · no callers', '  same.ts | 0/1', '    same ‹packages/x› | no callers',
    'y/src', '  k.ts | 0/1', '    run ‹packages/y› | in K · no callers', '  same.ts | 0/1', '    same ‹packages/y› | no callers'] },
  // ---- callers
  { id: 'CAL-01', req: 'R-CAL-1', name: 'callers go by path; several in one file are one row with their worst state', review: 'CALLERS', under: 'core', tree: [
    'mid | not changed · a.ts', '  top | not changed · top.ts',
    'b.ts | not changed · 2 callers · 3 call sites', '  abe | not changed · b.ts', '  zed | not changed · b.ts · 2 call sites',
    `${AMBER}part | changed, but not at the call · part.ts · 2 call sites`,
    `${AMBER}worst.ts | changed, but not at the call · 2 callers · 2 call sites`, `  ${AMBER}beside | changed, but not at the call · worst.ts`, '  done | call updated · worst.ts',
    'core.test.ts | test · 2 callers · 2 call sites', '  check1 | test · core.test.ts', '  check2 | test · core.test.ts', 'check3 | test · one.test.ts'] },
  { id: 'CAL-02', req: 'R-CAL-2', name: 'tests that call it do not count as callers left alone, and nearby edits are counted', review: 'CALLERS', rows: { core: `${RED}core | 5 of 6 callers not updated (2 edited nearby), 3 of 3 tests not updated` },
    hover: { core: { has: ['- mid', '- zed', '- abe', '- part', '- beside', '2 of them were edited', '3 of 3 tests', 'check1'], lacks: ['- check1', '- done'] } } },
  { id: 'CAL-03', req: 'R-CAL-1', name: 'a caller that calls itself back ends there', review: 'CALLERS', under: 'loop', tree: ['loop2 | not changed · core.ts', '  loop | already shown above'], hover: { 'loop2 > loop': { has: ['already shown'] } } },
  { id: 'CAL-04', req: 'R-CAL-3', name: 'the hover of a caller says where it is and how many of its calls moved', review: 'CALLERS', hover: {
    part: { has: ['src/part.ts', '2 call sites', '1 of 2 call sites updated', 'not on the line that calls', 'may still need updating'] }, beside: { has: ['src/worst.ts', '1 call site', 'may still need updating'], lacks: ['call sites updated'] },
    'worst.ts > done': { has: ['call updated'], lacks: ['may still need'] }, 'worst.ts': { has: ['2 functions', '2 call sites', 'beside — changed, but not at the call', 'done — call updated'] }, 'b.ts': { has: ['2 functions', '3 call sites'] }, 'core.test.ts': { has: ['check1 — test'] }, check1: { has: ['test/core.test.ts'], lacks: ['not changed'] } } },
  { id: 'CAL-05', req: 'R-CAL-3', name: 'a long list is all in the tree, and the hovers say how many they leave out', review: 'CALLERS', under: 'many.ts', tree: Array.from({ length: 13 }, (_, i) => `${M(i + 1)} | not changed · many.ts`),
    hover: { wide: { has: ['13 of 13 callers', `- ${M(10)}`, 'and 3 more'], lacks: [`- ${M(11)}`] }, 'many.ts': { has: [`- ${M(12)}`, 'and 1 more'], lacks: [`- ${M(13)}`] } } },
  { id: 'CAL-06', req: 'R-CAL-4', name: 'a caller in a file outside a committed review is not shown, also further up', review: 'BRANCH', under: 'api.ts', tree: [`${RED}api | 1 of 1 caller not updated`, '  known | not changed · known.ts'] },
  { id: 'CAL-12', req: 'R-CAL-4', name: 'when the only caller is such a file, nobody calls the function', review: 'BRANCH', under: 'lone.ts', tree: ['lone | no callers', 'quiet | no callers'] },
  { id: 'CAL-07', req: 'R-CAL-1', name: 'an edit beside the call is worse than no edit, which is worse than an updated call; files go by path, not by name', review: 'PAIRS', under: 'api', tree: [
    `${AMBER}z.ts | changed, but not at the call · 2 callers · 2 call sites`, `  ${AMBER}near | changed, but not at the call · z.ts`, '  still | not changed · z.ts',
    'a.ts | not changed · 2 callers · 2 call sites', '  moved | call updated · a.ts', '  still2 | not changed · a.ts',
    matches(/top\.ts \| not changed · top\.ts$/), matches(/^ {2}Callers could not be loaded/)] },
  { id: 'CAL-08', req: 'R-CAL-2', name: 'a call at the top of a file counts; a test alone does not flag a change', review: 'PAIRS', rows: { api: `${RED}api | 4 of 5 callers not updated (1 edited nearby)`, onlyTests: 'onlyTests | 1 of 1 test not updated', checks: 'checks | test · t.test.ts' }, hover: { api: { has: ['top.ts'] } } },
  { id: 'CAL-09', req: 'R-CAL-1', name: 'a function that calls itself does not open again', review: 'PAIRS', under: 'again', tree: ['again | already shown above'] },
  { id: 'CAL-10', req: 'R-CAL-3', name: 'a constructor edited beside its call is amber, as any other caller', review: 'MAKERS', rows: { format: `${RED}format | 1 of 1 caller not updated (1 edited nearby)`, Maker: `${AMBER}Maker | changed, but not at the call · maker.ts` }, hover: { Maker: { has: ['may still need updating'] } } },
  { id: 'CAL-11', req: 'R-VER-1', name: 'whoever makes an object is a caller of its constructor', review: 'MAKERS', under: 'box.ts', tree: [`${RED}constructor | 1 of 1 caller not updated`, '  pack | not changed · uses.ts'], hover: { constructor: { has: ['Box.constructor', '- pack'] } } },
  // ---- tests
  { id: 'TST-01', req: 'R-TST-1', name: 'before the tests are searched no row says a change is untested', review: 'BODIES', rows: { single: 'single | called from 1 place', unused: `${AMBER}unused | callers unknown` },
    hover: { single: { has: ['Tests are not searched yet', 'Find the tests that cover this review'], lacks: ['no test'] } } },
  { id: 'TST-02', req: 'R-TST-2', name: 'after the search each change says which test reaches it, how far none was found, or why it cannot tell', review: 'TESTS', under: 'api.ts', tree: [
    'covered | called from 1 place', '  checks | test · api.test.ts', '  Tested by checks',
    `${AMBER}value | callers unknown · tests ?`, VALUE_ONLY, '  Test reach unknown | referenced-as-value',
    'far | called from 1 place · no test', '  up1 | not changed · api.ts', '    up2 | not changed · api.ts', '      up3 | not changed · api.ts', '        deep | test · api.test.ts', '  No test within 2 caller level(s)',
    'bare | no callers · no test', '  No test within 2 caller level(s)'],
    hover: { bare: { has: ['no test within 2 caller level(s)'], lacks: ['not searched yet'] }, value: { has: ['test reachability unknown'], lacks: ['no test within'] }, covered: { lacks: ['no test', 'not searched', 'unknown'] } } },
  { id: 'TST-03', req: 'R-TST-2', name: 'a class a container builds is never called untested; the search goes as far as the setting says', review: 'REACH', under: 'src', tree: [
    'service.ts | 1 needs attention · 0/1 v', `  ${AMBER}constructor | DI-constructed · tests ?`, '    Test reach unknown | a DI container builds this class, so its callers are not visible',
    'api.ts | 0/3', '  valued | called from 1 place', '    t1 | test · a.test.ts', '    Tested by t1',
    '  near | called from 2 places', '    a.test.ts | test · 2 callers · 2 call sites', '      t2 | test · a.test.ts', '      t3 | test · a.test.ts', matches(/^ {4}Tested by t2/),
    '  far | called from 1 place · no test', '    mid | not changed · api.ts', '      t4 | test · a.test.ts', '    No test within 1 caller level(s)'] },
  // ---- a pull request read without checking it out
  { id: 'PRE-01', req: 'R-PRE-1', name: 'a function whose callers are not in the pull request has unknown callers, never none', review: 'PREVIEW', rows: { hidden: matches(/^amber hidden \| callers unknown/), inside: matches(/^inside \| call updated/), 'inside.ts > inside': matches(/^amber inside \| callers unknown/) },
    hover: { hidden: { has: ['its callers could not be found'], lacks: ['Nothing calls it'] }, 'inside.ts > inside': { lacks: ['nothing calls it'] } } },
  { id: 'PRE-02', req: 'R-PRE-1', name: 'its tests are unknown, never missing', review: 'PREVIEW', rows: { hidden: matches(/tests \?/) }, hover: { hidden: { has: ['tests outside it are not searched'], lacks: ['no test'] } } },
  { id: 'PRE-09', req: 'R-PRE-1', name: 'a skipped caller file leaves the result limited to files searched', review: 'MISSING', under: 'api',
    tree: ['No callers found in the files searched | files outside the pull request are not searched', matches(/^Test reach unknown/)] },
  { id: 'PRE-08', req: 'R-PRE-1', name: 'when every caller in the pull request was updated, those outside it are still unknown', review: 'PREVIEW', under: 'api.ts', tree: [
    `${AMBER}api | callers unknown · tests ?`, '  inside | call updated · inside.ts', `  ${OUTSIDE}`, NO_TESTS,
    `${AMBER}hidden | callers unknown · tests ?`, '  No callers found in the files searched | files outside the pull request are not searched', NO_TESTS],
    hover: { api: { has: ['the callers found so far are updated, but more may be missing', 'files outside the pull request are not searched'], lacks: ['Every caller', 'pr-files-only'] }, hidden: { lacks: ['pr-files-only'] } } },
  { id: 'PRE-03', req: 'R-PRE-2', name: 'the row of the review says what a preview cannot see, by language', review: 'PREVIEW', rows: { '#7': matches(/preview/) }, hover: { '#7': { has: ['callers outside this PR and tests are not searched', 'Go callers are from syntax only', 'Python callers are from syntax only', 'dynamic calls', 'check out the PR'] } } },
  { id: 'PRE-04', req: 'R-PRE-2', name: 'Python and Go are read from their text', review: 'PREVIEW', rows: { f: matches(/^amber f \| callers unknown/), main: matches(/^amber main \| callers unknown/), 'main.go > Top-level changes': 'Top-level changes | lines 1–2', 'x.kt': 'x.kt | Kotlin · not analysed yet' },
    hover: { f: { has: ['required parameter changed', 'base: `(n)`', 'head: `(n, m)`', 'no caller was found within the scope searched'] } } },
  { id: 'PRE-05', req: 'R-PRE-3', name: 'a file renamed and edited in the pull request is compared with its old text', review: 'PARTIAL', rows: { moved: `${RED}moved | 1 of 1 caller not updated — more may be missing · tests ?`, dropped: `${AMBER}dropped | deleted`, 'new.ts': 'new.ts | 2 need attention · 0/3 v' },
    hover: { moved: { has: ['base: `(n: number) => number`', 'head: `(n: number, to: number) => number`'], letter: 'R' }, 'new.ts': { has: ['renamed'], letter: 'R', tinted: true } } },
  { id: 'PRE-06', req: 'R-PRE-1', name: 'a test inside the pull request that reaches a change is named', review: 'PARTIAL', under: 'kept', tree: ['t | test · a.test.ts', OUTSIDE, 'Tested by t'], hover: { kept: { has: ['More callers may be missing'], lacks: ['tests outside it', 'unknown'] } } },
  { id: 'PRE-07', req: 'R-PRE-3', name: 'the same rename committed on a branch reads the same', review: 'RENAMED', rows: { moved: `${RED}moved | 1 of 1 caller not updated`, dropped: `${AMBER}dropped | deleted`, 'new.ts': 'new.ts | 2 need attention · 0/3 v' }, hover: { moved: { letter: 'R' }, 'new.ts': { has: ['renamed'], letter: 'R', tinted: true } } },
  // ---- what a row opens
  { id: 'OPN-01', req: 'R-OPN-1', name: 'a click on a change opens its first line in the diff, on a caller the call', review: 'ORDER', opens: {
    stale: { ...at('src/all.ts', 17), menu: CHANGE }, 'stale > user': { ...at('src/all.ts', 9), menu: CALL }, removed: at('src/all.ts', 1), 'Top-level changes': at('src/all.ts', 1), 'all.ts': at('src/all.ts', 1) } },
  { id: 'OPN-02', req: 'R-OPN-1', name: 'a caller in a file the review did not change opens that file at the call', review: 'CALLERS', opens: {
    'b.ts': { path: matches(/\/src\/b\.ts$/), side: '?', line: 1 }, 'b.ts > zed': { path: matches(/\/src\/b\.ts$/), side: '?', line: 3, menu: CALL } } },
  { id: 'OPN-03', req: 'R-OPN-1', name: 'a file without functions opens its diff, a deleted one what it was', review: 'FILES', opens: {
    'README.md': at('README.md', 1), 'top.ts': at('src/deep/top.ts', 1), 'b.md': { path: '/docs/guide/b.md', side: '?', line: 1 }, 'gone.ts': { path: '/src/gone.ts', side: '?', line: 1 }, gone1: { path: '/src/gone.ts', side: '?', line: 1 } } },
  { id: 'OPN-04', req: 'R-OPN-1', name: 'in a preview the same, under the new name of a renamed file', review: 'PARTIAL', opens: { moved: { ...at('src/new.ts', 13), menu: CHANGE }, calls: { ...at('src/caller.ts', 3), menu: CALL } } },
  // ---- settings
  { id: 'SET-01', req: 'R-SET-1', name: 'rows can spell out what changed, and keep their colour with file icons', review: 'SPELLED', rows: {
    user: 'user | not changed · all.ts', stale: `${RED}stale | 1 of 1 caller not updated · required param`, handled: 'handled | all callers updated · required param', removed: `${AMBER}removed | deleted`, quiet: 'quiet | no callers' } },
  { id: 'SET-02', req: 'R-SET-1', name: 'callers keep their colour with file icons', review: 'PAIRS', rows: { near: `${AMBER}near | changed, but not at the call · z.ts`, 'api > z.ts': matches(/^amber /), 'api > a.ts': matches(/^a\.ts/) } },
];

module.exports = { scenarios };
