// @ts-check
'use strict';
// The reviews whose rows the scenarios read (SPEC.md). Each is one window: files committed on `main`
// and what changed in them since. `pull` opens the change as a preview of pull request #7;
// otherwise it is left uncommitted and the review is "Uncommitted (agent)".

const lines = (/** @type {string[]} */ ...l) => `${l.join('\n')}\n`;
/** A function of one number, in three lines. */
const fn = (/** @type {string} */ name, /** @type {string} */ body = 'n', /** @type {string} */ params = 'n: number') => lines(`export function ${name}(${params}): number {`, `  return ${body};`, '}');
const filler = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `const pad${i} = ${i};`);
const use = (/** @type {string} */ names, /** @type {string} */ from) => lines(`import { ${names} } from '${from}';`);

/**
 * @typedef {{ base: Record<string, string>, change: Record<string, string|null>, pull?: boolean, fault?: import('../harness/github').Fault, beside?: Record<string, string>, settings?: Record<string, any>, then?: Array<[string, any?]> }} Review
 *   `beside`: the change is committed on a branch, and these files are left untracked
 *   `then`: what the person does before the rows are read
 */

/** Changes whose signature or errors changed, by what became of their callers. */
const SIGNATURES = {
  base: {
    'src/api.ts': fn('none') + fn('handled') + fn('one') + fn('some') + fn('near') + fn('value') + fn('valueCalled') + fn('valueStale') + fn('thrower') + fn('half'),
    'src/uses.ts': use('handled, one, some, near, value, valueCalled, valueStale, thrower, half', './api')
      + fn('h1', 'handled(n)') + fn('o1', 'one(n)') + fn('s1', 'some(n)') + fn('s2', 'some(n)') + fn('s3', 'some(n)')
      + lines('export function n1(n: number): number {', '  const a = 1;', '  return near(n) + a;', '}') + fn('v1', 'valueCalled(n)') + fn('v2', 'valueStale(n)') + fn('t1', 'thrower(n)')
      + lines('export function hf(n: number): number {', '  const a = half(n);', '  return half(a);', '}')
      + lines('export const table = [value, valueCalled, valueStale];'),
  },
  change: {
    'src/api.ts': ['none', 'handled', 'one', 'some', 'near', 'value', 'valueCalled', 'valueStale'].map((f) => fn(f, 'n', 'n: number, to: number')).join('')
      + lines('export function thrower(n: number): number {', "  if (n < 0) throw new RangeError('negative');", '  return n;', '}') + fn('half', 'n', 'n: number, to: number'),
    'src/uses.ts': use('handled, one, some, near, value, valueCalled, valueStale, thrower, half', './api')
      + fn('h1', 'handled(n, 1)') + fn('o1', 'one(n)') + fn('s1', 'some(n, 1)') + fn('s2', 'some(n)') + fn('s3', 'some(n)')
      + lines('export function n1(n: number): number {', '  const a = 2;', '  return near(n) + a;', '}') + fn('v1', 'valueCalled(n, 1)') + fn('v2', 'valueStale(n)') + fn('t1', 'thrower(n)')
      + lines('export function hf(n: number): number {', '  const a = half(n, 1);', '  return half(a);', '}')
      + lines('export const table = [value, valueCalled, valueStale];'),
  },
};

const BODY_USES = use('unused, single, both, mixed, value, valueCalled', './api') + fn('one', 'single(n)') + fn('b1', 'both(n)') + fn('b2', 'both(n)') + fn('m1', 'mixed(n)') + fn('m2', 'mixed(n)') + fn('c1', 'valueCalled(n)') + lines('export const table = [value, valueCalled];');
/** Changes inside functions only. */
const BODIES = {
  base: { 'src/api.ts': fn('unused') + fn('single') + fn('both') + fn('mixed') + fn('value') + fn('valueCalled'), 'src/uses.ts': BODY_USES },
  change: { 'src/api.ts': ['unused', 'single', 'both', 'mixed', 'value', 'valueCalled'].map((f) => fn(f, 'n + 1')).join(''),
    'src/uses.ts': BODY_USES.replace('both(n)', 'both(n + 1)').replace('return both(n);', 'return both(n + 2);').replace('mixed(n)', 'mixed(n + 1)') },
};

/** A class a container builds, whose constructor changes. */
const CONTAINER = {
  base: { 'src/service.ts': lines('declare function Injectable(): any;', '@Injectable()', 'export class Service {', '  constructor(private a: number) {}', '  run(): number {', '    return this.a;', '  }', '}') },
  change: { 'src/service.ts': lines('declare function Injectable(): any;', '@Injectable()', 'export class Service {', '  constructor(private a: number, private b: number) {}', '  run(): number {', '    return this.a;', '  }', '}') },
};

/** The editor's TypeScript server worked and now fails: a new review asks it in vain. */
const FAILING = { base: { 'src/api.ts': fn('body') + fn('sign') + fn('left') }, change: { 'src/api.ts': fn('body', 'n + 1') + fn('sign', 'n', 'n: number, to: number') },
  then: /** @type {Array<[string, any?]>} */ ([['server', 'fails'], ['palette', 'Refresh']]) };

/** Files of every kind, in folders of every shape. */
const FILES = {
  base: {
    'README.md': lines('a'), 'docs/guide/a.md': lines('a'), 'docs/guide/b.md': lines('b'), 'old/name.md': lines('one', 'two', 'three', 'four'),
    'src/deep/er/risky.ts': fn('risky') + fn('uses', 'risky(n)'), 'src/deep/er/calm.ts': fn('calm'), 'src/deep/top.ts': lines("export const a = '1';", "export const b = '2';", "export const c = '3';") + fn('kept') + lines("export const d = '4';"),
    'src/gone.ts': fn('gone1') + fn('gone2'), 'src/quiet/two.ts': fn('q1') + fn('q2'), 'src/quiet/one.ts': fn('q3'), 'src/quiet/an.ts': fn('q4'),
    'a/very/long/way/down/to/the/last/folder/of/all/file.md': lines('a'), 'odd/a```b.md': lines('a'),
  },
  change: {
    'README.md': lines('b'), 'docs/guide/a.md': lines('A'), 'docs/guide/b.md': null, 'old/name.md': null, 'new/name.md': lines('one', 'two', 'three', 'four'),
    'src/deep/er/risky.ts': fn('risky', 'n', 'n: number, to: number') + fn('uses', 'risky(n)'), 'src/deep/er/calm.ts': fn('calm', 'n + 1'),
    'src/deep/top.ts': lines("export const a = '0';", "export const b = '0';") + fn('kept') + lines("export const d = '0';"),
    'src/gone.ts': null, 'src/quiet/two.ts': fn('q1', 'n + 1') + fn('q2', 'n + 1'), 'src/quiet/one.ts': fn('q3', 'n + 1'), 'src/quiet/an.ts': fn('q4', 'n + 1'),
    'a/very/long/way/down/to/the/last/folder/of/all/file.md': lines('b'), 'odd/a```b.md': lines('b'),
    'tool/main.kt': lines('fun main() {}'), 'tool/main.go': lines('package main', '', 'func main() {}'),
  },
};

/** One file with changes of every level, written in another order than they are shown. */
const ORDER = {
  base: { 'src/all.ts': lines("export const first = '1';") + fn('quiet') + fn('called') + fn('user', 'called(n) + stale(n)') + fn('handled') + fn('user2', 'handled(n)') + fn('removed') + fn('stale') + fn('quiet2') },
  change: { 'src/all.ts': lines("export const first = '2';") + fn('quiet', 'n + 1') + fn('called', 'n + 1') + fn('user', 'called(n) + stale(n)') + fn('handled', 'n', 'n: number, to: number') + fn('user2', 'handled(n, 1)') + fn('stale', 'n', 'n: number, to: number') + fn('quiet2', 'n + 1') },
};

const klass = (/** @type {string} */ name, /** @type {string} */ body, /** @type {string} */ extra = '') => lines(`export class ${name} {`, '  run(n: number): number {', `    return ${body};`, '  }', ...(extra ? [extra] : []), '}');
const nested = (/** @type {string} */ body) => lines('export function outer(n: number): number {', '  const pad = 1;', '  function inner(m: number): number {', `    return ${body};`, '  }', '  return inner(n) + pad;', '}');
/** Names that need their container to be told apart, and names that do not. */
const NAMES = {
  base: { 'src/two.ts': klass('A', 'n') + klass('B', 'n'), 'src/one.ts': klass('Only', 'n', '  stop(): number { return 1; }'), 'src/mixed.ts': klass('C', 'n') + fn('free'), 'src/nested.ts': nested('m'), 'src/removed.ts': klass('D', 'n') + fn('beside'),
    'packages/x/tsconfig.json': lines('{}'), 'packages/y/tsconfig.json': lines('{}'), 'packages/x/src/same.ts': fn('same'), 'packages/y/src/same.ts': fn('same'), 'packages/x/src/k.ts': klass('K', 'n'), 'packages/y/src/k.ts': klass('K', 'n') },
  change: { 'src/two.ts': klass('A', 'n + 1') + klass('B', 'n + 1'), 'src/one.ts': klass('Only', 'n + 1', '  stop(): number { return 2; }'), 'src/mixed.ts': klass('C', 'n + 1') + fn('free', 'n + 1'), 'src/nested.ts': nested('m + 1'), 'src/removed.ts': lines('export class D {', '}') + fn('beside', 'n + 1'),
    'packages/x/src/same.ts': fn('same', 'n + 1'), 'packages/y/src/same.ts': fn('same', 'n + 1'), 'packages/x/src/k.ts': klass('K', 'n + 1'), 'packages/y/src/k.ts': klass('K', 'n + 1') },
};

const many = Array.from({ length: 13 }, (_, i) => `m${String(i + 1).padStart(2, '0')}`);
/** Callers of one change: grouped by file, further up, in a circle, in tests. */
const CALLERS = {
  base: {
    'src/core.ts': fn('core') + fn('loop', 'n > 0 ? loop2(n - 1) : 0') + fn('loop2', 'loop(n)') + fn('wide'),
    'src/b.ts': use('core', './core') + fn('zed', 'core(n) + core(1)') + fn('abe', 'core(n)'),
    'src/a.ts': use('core', './core') + fn('mid', 'core(n)'), 'src/top.ts': use('mid', './a') + fn('top', 'mid(n)'),
    'src/worst.ts': use('core', './core') + fn('done', 'core(n)') + lines('export function beside(n: number): number {', '  const a = 1;', '  return core(n) + a;', '}'),
    'src/part.ts': use('core', './core') + lines('export function part(n: number): number {', '  const a = core(n);', '  return core(a);', '}'),
    'src/many.ts': use('wide', './core') + many.map((m) => fn(m, 'wide(n)')).join(''),
    'test/core.test.ts': use('core', '../src/core') + fn('check1', 'core(n)') + fn('check2', 'core(n)'), 'test/one.test.ts': use('core', '../src/core') + fn('check3', 'core(n)'),
  },
  change: {
    'src/core.ts': fn('core', 'n', 'n: number, to: number') + fn('loop', 'n > 0 ? loop2(n - 1) : 1') + fn('loop2', 'loop(n)') + fn('wide', 'n', 'n: number, to: number'),
    'src/worst.ts': use('core', './core') + fn('done', 'core(n, 1)') + lines('export function beside(n: number): number {', '  const a = 2;', '  return core(n) + a;', '}'),
    'src/part.ts': use('core', './core') + lines('export function part(n: number): number {', '  const a = core(n, 1);', '  return core(a);', '}'),
  },
};

/** The test search, once the person asked for it: a change a test reaches, one none reaches, one it cannot tell. */
const TESTS = {
  base: { 'src/api.ts': fn('covered') + fn('bare') + fn('value') + fn('far') + fn('up1', 'far(n)') + fn('up2', 'up1(n)') + fn('up3', 'up2(n)') + lines('export const table = [value];'),
    'test/api.test.ts': use('covered, up3', '../src/api') + fn('checks', 'covered(n)') + fn('deep', 'up3(n)') },
  change: { 'src/api.ts': fn('covered', 'n + 1') + fn('bare', 'n + 1') + fn('value', 'n + 1') + fn('far', 'n + 1') + fn('up1', 'far(n)') + fn('up2', 'up1(n)') + fn('up3', 'up2(n)') + lines('export const table = [value];') },
  then: /** @type {Array<[string, any?]>} */ ([['palette', 'Find the tests that cover this review']]),
};

/** A pull request read without checking it out: only its own files are searched. */
const PREVIEW = {
  base: { 'src/api.ts': fn('api') + fn('hidden'), 'src/inside.ts': use('api', './api') + fn('inside', 'api(n)'), 'src/outside.ts': use('api, hidden', './api') + fn('outside', 'api(n) + hidden(n)'), 'src/a.py': lines('def f(n):', '    return n'), 'old/name.md': lines('one', 'two', 'three', 'four'), 'gone.md': lines('a') },
  change: { 'src/api.ts': fn('api', 'n', 'n: number, to: number') + fn('hidden', 'n', 'n: number, to: number'), 'src/inside.ts': use('api', './api') + fn('inside', 'api(n) + 1'), 'src/a.py': lines('def f(n, m):', '    return n'),
    'src/main.go': lines('package main', '', 'func main() {}'), 'src/x.kt': lines('fun x() {}'), 'old/name.md': null, 'new/name.md': lines('one', 'two', 'three', 'five'), 'gone.md': null },
  pull: true,
};

/** A commit on a branch, and beside it a file git does not know that calls the changed function. */
const BRANCH = {
  base: { 'src/api.ts': fn('api'), 'src/known.ts': use('api', './api') + fn('known', 'api(n)'), 'src/lone.ts': fn('lone') + fn('quiet') },
  change: { 'src/api.ts': fn('api', 'n', 'n: number, to: number'), 'src/lone.ts': fn('lone', 'n', 'n: number, to: number') + fn('quiet', 'n + 1') },
  beside: { 'src/scratch.ts': use('api', './api') + fn('scratch', 'api(n)'), 'src/further.ts': use('known', './known') + fn('further', 'known(n)'), 'src/only.ts': use('lone, quiet', './lone') + fn('only', 'lone(n) + quiet(n)') }, settings: { 'impactTree.mode': 'pr' },
};

const consts = (/** @type {string[]} */ ...names) => lines(...names.map((n) => `const ${n} = 1;`));
/** Lines outside functions, changed in several places, and one removed. */
const TOPLEVEL = {
  base: { 'src/l.ts': consts('a', 'b', 'c', 'd', 'e') + fn('f') + consts('g', 'h', 'i', 'j', 'k', 'l') },
  change: { 'src/l.ts': consts('a2', 'b2', 'c', 'd2', 'e') + fn('f', 'n + 1') + consts('g', 'h', 'j', 'k', 'l') },
};

// ---- where two facts meet: each pair below differs in one of them, so that one decides --------
const NEW = 'n: number, to: number';
const risky = (/** @type {string[]} */ ...names) => names.map((f) => fn(f, 'n', NEW)).join('');
const plain = (/** @type {string[]} */ ...names) => names.map((f) => fn(f)).join('');
const edited = (/** @type {string[]} */ ...names) => names.map((f) => fn(f, 'n + 1')).join('');
/**
 * Order. `z/red` is worse than `z/one`, which has more flagged; `z/one` has more flagged than `z/two`,
 * which has more files and changes. In `q`: worse, then larger, then by path, against the alphabet.
 */
const RANK = {
  base: { 'z/one/a.ts': plain('a1', 'a2', 'a3'), 'z/two/b.ts': plain('b1', 'b1x', 'b1y'), 'z/two/c.ts': plain('c1', 'c1x', 'c1y'), 'z/red/d.ts': plain('d1') + fn('d1u', 'd1(n)'),
    'q/big.ts': plain('g1', 'g2'), 'q/a.ts': plain('g3'), 'q/called.ts': plain('g4') + fn('g4u', 'g4(n)') },
  change: { 'z/one/a.ts': null, 'z/two/b.ts': edited('b1x', 'b1y'), 'z/two/c.ts': edited('c1x', 'c1y'), 'z/red/d.ts': risky('d1') + fn('d1u', 'd1(n)'),
    'q/big.ts': edited('g1', 'g2'), 'q/a.ts': edited('g3'), 'q/called.ts': edited('g4') + fn('g4u', 'g4(n)') },
};

const twice = (/** @type {string} */ name, /** @type {string} */ callee, /** @type {number} */ a) => lines(`export function ${name}(n: number): number {`, `  const a = ${a};`, `  return ${callee}(n) + a;`, '}');
/** Callers of one change by what happened to each, two by two in one file; by path and not by file name; at the top of a file; tests only. */
const PAIRS = {
  base: { 'src/api.ts': plain('api', 'onlyTests', 'self') + fn('again', 'n > 0 ? again(n - 1) : 0'),
    'src/a/z.ts': use('api', '../api') + fn('still', 'api(n)') + twice('near', 'api', 1), 'src/b/a.ts': use('api', '../api') + fn('still2', 'api(n)') + fn('moved', 'api(n)'),
    'src/c/top.ts': use('api', '../api') + lines('export const started = api(1);'), 'test/t.test.ts': use('onlyTests', '../src/api') + fn('checks', 'onlyTests(n)') },
  change: { 'src/api.ts': risky('api', 'onlyTests') + fn('self') + fn('again', 'n > 1 ? again(n - 1) : 0'),
    'src/a/z.ts': use('api', '../api') + fn('still', 'api(n)') + twice('near', 'api', 2), 'src/b/a.ts': use('api', '../api') + fn('still2', 'api(n)') + fn('moved', 'api(n, 1)') },
  settings: { 'impactTree.iconMode': 'file' },
};

const maker = (/** @type {number} */ a, /** @type {string} */ call) => lines('export class Maker {', '  size: number;', '  constructor() {', `    const a = ${a};`, `    this.size = ${call} + a;`, '  }', '}');
const box = (/** @type {string} */ params) => lines('export class Box {', `  constructor(${params}) {}`, '}');
/** Constructors: as the caller, edited beside the call; as the change, with its callers. */
const MAKERS = {
  base: { 'src/api.ts': plain('format'), 'src/maker.ts': use('format', './api') + maker(1, 'format(1)'), 'src/box.ts': box('public a: number'),
    'src/uses.ts': use('Box', './box') + lines('export function pack(): Box {', '  return new Box(1);', '}') },
  change: { 'src/api.ts': risky('format'), 'src/maker.ts': use('format', './api') + maker(2, 'format(1)'), 'src/box.ts': box('public a: number, public b: number') },
};

/** The test search where the callers are not all known, one level deep. */
const REACH = {
  base: { ...CONTAINER.base, 'src/api.ts': plain('valued', 'near', 'far') + fn('mid', 'far(n)') + lines('export const table = [valued];'),
    'test/a.test.ts': use('valued, near, mid', '../src/api') + fn('t1', 'valued(n)') + fn('t2', 'near(n)') + fn('t3', 'near(n)') + fn('t4', 'mid(n)') },
  change: { ...CONTAINER.change, 'src/api.ts': edited('valued', 'near', 'far') + fn('mid', 'far(n)') + lines('export const table = [valued];') },
  settings: { 'impactTree.reachDepth': 1 }, then: TESTS.then,
};

/** A preview whose search cannot follow every call; a file renamed and edited; a test in the pull request. */
const PARTIAL = {
  base: { 'src/svc.py': lines('class Service:', '    def find(self, n):', '        return n', '', '    def read(self, n):', '        return n'),
    'src/uses.py': lines('from svc import Service', '', 'def known():', '    return Service().find(1)', '', 'def reads():', '    return Service().read(1)', '', 'def other(x):', '    return x.find(1) + x.read(1)'),
    'src/bye.ts': plain('bye'), 'src/old.ts': lines(...filler(12)) + plain('moved', 'kept', 'dropped'), 'src/caller.ts': use('moved', './old') + fn('calls', 'moved(n)'), 'test/a.test.ts': use('kept', '../src/old') + fn('t', 'kept(n)') },
  change: { 'src/svc.py': lines('class Service:', '    def find(self, n, m):', '        return n', '', '    def read(self, n):', '        return n + 1'),
    'src/uses.py': lines('from svc import Service', '', 'def known():', '    return Service().find(1, 2)', '', 'def reads():', '    return Service().read(1)', '', 'def other(x):', '    return x.find(1) + x.read(1)'),
    'src/bye.ts': null, 'src/hello.ts': plain('hello'), 'src/old.ts': null, 'src/new.ts': lines(...filler(12)) + risky('moved') + edited('kept'), 'src/caller.ts': use('moved', './new') + fn('calls', 'moved(n)'), 'test/a.test.ts': use('kept', '../src/new') + fn('t', 'kept(n)') },
  pull: true,
};
const finder = (/** @type {string} */ find, /** @type {string} */ read, /** @type {string} */ drop) => lines('export class Service {', `  find(${find}): number {`, '    return n;', '  }', '  read(n: number): number {', `    return ${read};`, '  }', `  drop(${drop}): number {`, '    return n;', '  }', '}');
const finds = (/** @type {string} */ find) => use('Service', './service') + lines('declare function pick(): any;', 'export class User {', '  constructor(private svc: Service) {}', '  known(): number {', `    return this.svc.find(${find});`, '  }', '  reads(): number {', '    return this.svc.read(1);', '  }', '  drops(): number {', '    return this.svc.drop(1);', '  }', '  other(): number {', '    return pick().find(1) + pick().read(1) + pick().drop(1);', '  }', '}');
/** A preview that finds some callers and meets calls it cannot follow. */
const CUT = { base: { 'src/service.ts': finder('n: number', 'n', 'n: number'), 'src/user.ts': finds('1') }, change: { 'src/service.ts': finder(NEW, 'n + 1', NEW), 'src/user.ts': finds('1, 2') }, pull: true };

/** The same rename, committed on a branch here. */
const RENAMED = { base: PARTIAL.base, change: PARTIAL.change, beside: {}, settings: { 'impactTree.mode': 'pr' } };

const thrower = (/** @type {string} */ name, /** @type {string} */ error) => lines(`export function ${name}(n: number): number {`, `  if (n < 0) throw ${error};`, '  return n;', '}');
/** One function per kind of change to what a function takes, gives back or throws. */
const KINDS = {
  base: { 'src/k.ts': plain('rest', 'opt', 'req') + fn('loosened', 'n', 'n: number, m: number') + fn('tightened', 'n', 'n: number, m?: number') + fn('removed', 'n', 'n: number, m: number') + plain('typed', 'renamed') + plain('returns', 'sync') + fn('middle', 'n', 'n: number, z: number')
    + thrower('reworded', "new Error('old')") + thrower('retyped', "new Error('old')") + plain('both') + thrower('another', "new Error('a')") },
  change: { 'src/k.ts': fn('rest', 'n', 'n: number, ...m: number[]') + fn('opt', 'n', 'n: number, m?: number') + fn('req', 'n', NEW) + fn('loosened', 'n', 'n: number, m?: number') + fn('tightened', 'n', 'n: number, m: number') + fn('removed') + fn('typed', 'n', 'n: 1') + fn('renamed', 'm', 'm: number')
    + fn('returns').replace(': number {', ': 1 {') + fn('sync').replace('export function', 'export async function') + fn('middle', 'n', 'n: number, m: number, z: number')
    + thrower('reworded', "new Error('new')") + thrower('retyped', "new TypeError('old')") + thrower('both', "new Error('no')").replace('n: number', NEW)
    + thrower('another', "new Error('b')").replace('  return n;', "  if (n > 9) throw new Error('c');\n  return n;") },
  settings: { 'impactTree.rowDetail': 'inline' },
};

const shapes = (/** @type {string} */ add, /** @type {string} */ param) => lines('export class Host {', '  run(n: number): number {', `    function helper(m: number${param}): number {`, `      return m${add};`, '    }', '    return helper(n);', '  }',
  `  field = (n: number${param}): number => n${add};`, '  useField(): number {', '    return this.field(1);', '  }', '}',
  `export const arrow = (n: number${param}): number => n${add};`, 'export function usesArrow(): number {', '  return arrow(1);', '}',
  `export default function (n: number${param}): number {`, `  return n${add};`, '}');
/** Functions written in other ways, each with a caller in the file: here and in a preview. */
const SHAPES = { base: { 'src/s.ts': shapes('', '') }, change: { 'src/s.ts': shapes('', ', to: number') } };
const SHAPES_PULL = { ...SHAPES, pull: true };

const holds = (/** @type {string} */ to) => lines("import { handed, wrapped, bound, picked, drawn, typed, checked, linked, passedOn } from './api';", "import { Card } from './card';", `export const table = [handed];`, `export const later = bound.bind(null, 1);`, 'export const { a = picked } = {} as { a?: typeof picked };',
  'export type Same = typeof typed;', "export const has = typeof checked === 'function';", '/** As {@link linked}. */', 'export const n = 1;', `export const once = wrapped(1${to}) + (wrapped)(1);`, "export { passedOn } from './api';",
  ...['handed', 'bound', 'picked', 'typed', 'checked', 'linked', 'passedOn'].flatMap((f) => [`export function use_${f}(): number {`, `  return ${f}(1${to});`, '}']),
  'export function page(): unknown {', `  return <Card n={1}${to ? ' to={2}' : ''}></Card>;`, '}');
const card = (/** @type {string} */ to) => lines(`export function Card(props: { n: number${to} }): unknown {`, '  return props.n;', '}');
const common = (/** @type {string} */ params, /** @type {string} */ to) => lines(`function common(${params}) {`, '  return n;', '}', 'function useCommon() {', `  return common(1${to});`, '}', 'module.exports = { common, useCommon };');
const VALUED = ['handed', 'wrapped', 'bound', 'picked', 'typed', 'checked', 'linked', 'passedOn'];
/** Every caller moved: what else is done with the function decides. */
const VALUES = {
  base: { 'src/api.ts': plain(...VALUED), 'src/card.tsx': card(''), 'src/holds.tsx': holds(''), 'src/common.js': common('n', ''),
    'tsconfig.json': lines('{ "compilerOptions": { "jsx": "preserve", "allowJs": true } }') },
  change: { 'src/api.ts': risky(...VALUED), 'src/card.tsx': card('; to: number'), 'src/holds.tsx': holds(', 2'), 'src/common.js': common('n, to', ', 2') },
};

const checks = (/** @type {string} */ to) => use('tested, half, moved, both', '../src/api') + fn('t1', 'tested(n)') + fn('t2', `half(n${to})`) + fn('t3', 'half(n)') + fn('t4', `moved(n${to})`) + fn('t5', 'both(n)');
/** Tests that call a changed function, some of them left as they were. */
const TESTED = {
  base: { 'src/api.ts': plain('tested', 'half', 'moved', 'both'), 'src/uses.ts': use('both', './api') + fn('user', 'both(n)'), 'test/api.test.ts': checks('') },
  change: { 'src/api.ts': risky('tested', 'half', 'moved', 'both'), 'src/uses.ts': use('both', './api') + fn('user', 'both(n, 1)'), 'test/api.test.ts': checks(', 1') },
};

/** Imports bind names, but a default in the binding can pass a local function on. */
const callbacks = (/** @type {string} */ to) => lines(
  'export async function load() {', '  const { run = fallback } = await import("./plugin");', '  return run(1);', '}',
  'const { run = backup } = require("./plugin");', 'run(1);', 'export const callbacks = [mixed];',
  ...['fallback', 'backup', 'mixed', 'viaTest'].map((f) => fn('use_' + f, `${f}(n${to})`)));
const callbackNames = ['fallback', 'backup', 'mixed', 'viaTest'];
const MIXED = {
  base: { 'src/api.ts': plain(...callbackNames) + callbacks(''), 'src/plugin.ts': lines('export const run = undefined;'),
    'test/api.test.ts': use('mixed, viaTest', '../src/api') + fn('untouched', 'mixed(n)') + lines('const list = [viaTest];', 'list[0](1);') },
  change: { 'src/api.ts': risky(...callbackNames) + callbacks(', 2') },
};

/** Every repository has a TypeScript project, unless it says where its projects are. @type {Record<string, Review>} */
const reviews = { BRANCH, TOPLEVEL, RANK, PAIRS, MAKERS, REACH, PARTIAL, CUT, RENAMED, KINDS, VALUES, TESTED, SHAPES, SHAPES_PULL, SIGNATURES, BODIES, CONTAINER, FAILING, FILES, ORDER, NAMES, CALLERS, TESTS, PREVIEW,
  MIXED, TESTED_PULL: { ...TESTED, pull: true },
  MISSING: { ...PREVIEW, fault: { on: '/contents/src/inside.ts', how: 'http 500' } },
  SPELLED: { ...ORDER, settings: { 'impactTree.rowDetail': 'inline', 'impactTree.iconMode': 'file' } } };
for (const r of Object.values(reviews)) if (!Object.keys(r.base).some((f) => f.endsWith('tsconfig.json'))) r.base = { ...r.base, 'tsconfig.json': lines('{}') };

module.exports = { reviews };
