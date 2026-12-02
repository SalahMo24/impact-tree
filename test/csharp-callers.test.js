'use strict';
// C#'s editor callers (Part C, C5; src/languages/csharp/editor-extras.js and the provider's
// probe): Roslyn's call hierarchy faked, as C0b measured it (`Impl.M` and `IFoo.M` disjoint,
// top-level callers named `Program.<top-level-statements-entry-point>`, no item for a primary
// constructor, method groups listed as calls), applied through the shared `applyCallerExtras`
// as the editor's resolver and the harness apply it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createCsharpSyntacticIndex } = require('../src/languages/csharp/syntactic-index');
const { csharpOutline } = require('../src/languages/csharp/outline');
const {
  createCsharpEditorExtras, EMPTY_ANSWER_REASON, VALUE_USE_REASON, NOT_COMPUTED, PRIMARY_CONSTRUCTOR_REASON, NOT_LOADED_REASON, isCsharpCallSite,
  PROPERTY_REASON, STALE_TARGET_REASON, SERVER_CHANGED_REASON, shortCallerName, NO_INDEX_REASON,
  SERVER_MISSED_REASON, SERVER_MISSED_NOTICE, LOAD_CHECK_REASON, MAX_CROSS_CHECK_ROWS,
} = require('../src/languages/csharp/editor-extras');
const { createCsharpProvider, createServerStateTracker, NO_HIERARCHY_NOTE, STILL_LOADING_REASON } = require('../src/languages/csharp/provider');
const { createHierarchyResolver } = require('./lsp-harness/harness-languages');

const ROOT = '/repo';
const LIB = `namespace Lib;
public interface IFoo { int M(int x); }
public class Impl : IFoo
{
    public int M(int x) => x;
    public void Use() { M(1); }
}
public class Svc(IFoo foo) { public void Run() { foo.M(1); } }
public static class Handlers
{
    public static void H() { }
    public static void Reg() { Map(H); }
    static void Map(System.Action a) { }
}
public sealed class Ctor { public Ctor(int a) { } }
public class Local
{
    static readonly int F = Helper.Twice(2);
    public int Run() { int Inner() => Helper.Twice(1); return Inner(); }
    public int Doubled { get { return Helper.Twice(3); } }
}
public static class Helper { public static int Twice(int x) => x * 2; }
`;
const PROGRAM = `using Lib;
var i = new Impl();
i.M(5);
new Svc(i).Run();
`;
const FILES = { 'Lib/Shapes.cs': LIB, 'App/Program.cs': PROGRAM };
const abs = (/** @type {string} */ rel) => path.join(ROOT, rel);
const textOf = (/** @type {string} */ file) => /** @type {Record<string, string>} */ (FILES)[path.relative(ROOT, file)] ?? null;
const index = createCsharpSyntacticIndex(Object.entries(FILES).map(([p, text]) => ({ path: p, text })), { root: ROOT, scope: 'test' });
// The index without its cross-check (C7 F3, `directCallersOf`): for tests whose faked Roslyn
// answer leaves out a direct caller on purpose (an empty answer, a subset of rows), so they
// check the rule they are about, not the cross-check (its own tests below).
const noCrossCheck = { ...index, directCallersOf: undefined, missedCallersOf: undefined };

/** The outline member `name` (of `member` kind) in `rel`: its name position. */
function posOf(/** @type {string} */ rel, /** @type {string} */ member, /** @type {string} */ name, /** @type {string|null} */ typeName = null) {
  /** @type {number|null} */
  let found = null;
  const walk = (/** @type {any[]} */ list) => {
    for (const s of list) {
      if (s.csharp && s.csharp.member === member && (s.csharp.decl ? s.csharp.decl.name : s.csharp.typeName || s.name) === name && (!typeName || s.csharp.typeName === typeName)) found = s.selectionRange.start;
      if (s.children) walk(s.children);
    }
  };
  walk(/** @type {any[]} */ (csharpOutline(/** @type {string} */ (textOf(abs(rel))), { fileName: path.basename(rel) })));
  assert.ok(found != null, `${rel}: no ${member} ${name}`);
  return /** @type {number} */ (found);
}

const LIB_FILE = abs('Lib/Shapes.cs');
const PROGRAM_FILE = abs('App/Program.cs');
const at = (/** @type {string} */ text, /** @type {string} */ needle, offset = 0) => { const i = text.indexOf(needle); assert.ok(i >= 0, needle); return i + offset; };
const site = (/** @type {string} */ text, /** @type {string} */ needle, /** @type {string} */ name) => { const s = at(text, needle) + needle.indexOf(name); return { start: s, end: s + name.length }; };

/** A caller row as Roslyn's services give it. */
const row = (/** @type {string} */ file, /** @type {string} */ label, /** @type {number} */ pos, /** @type {Array<{ start: number, end: number }>} */ callSites) => ({ file, label, pos, test: false, sites: callSites.length, callSites });

/**
 * Fake services: an item at each position in `answers` (`null`: no item), its incoming calls.
 * @param {Map<string, any[]|null>} answers keyed `file#pos`
 */
function fakeServices(answers) {
  const asked = /** @type {string[]} */ ([]);
  return {
    asked,
    available: async () => ({ ok: true }),
    async prepareCallHierarchy(/** @type {any} */ doc, /** @type {number} */ pos) {
      const id = `${doc.file}#${pos}`;
      asked.push(id);
      return answers.has(id) && answers.get(id) !== null ? [{ id }] : null;
    },
    async incomingCalls(/** @type {any} */ item) { return answers.get(item.id) || []; },
    async references() { return []; },
  };
}

const IMPL_M = posOf('Lib/Shapes.cs', 'method', 'M', 'Impl');
const IFOO_M = posOf('Lib/Shapes.cs', 'method', 'M', 'IFoo');
const USE = posOf('Lib/Shapes.cs', 'method', 'Use', 'Impl');
const RUN = posOf('Lib/Shapes.cs', 'method', 'Run', 'Svc');

function resolverWith(/** @type {Map<string, any[]|null>} */ answers, extrasOptions = {}) {
  const services = fakeServices(answers);
  const extras = createCsharpEditorExtras({ readText: textOf, repoRoot: ROOT, indexOf: async () => index, ...extrasOptions });
  return { services, resolver: createHierarchyResolver(/** @type {any} */ (services), { extras }) };
}

test('an implementation: the interface member is asked too, its rows labelled "through IFoo"; top-level callers are the module row', async () => {
  const answers = new Map([
    [`${LIB_FILE}#${IMPL_M}`, [
      row(LIB_FILE, 'Impl.Use()', USE, [site(LIB, '{ M(1); }', 'M')]),
      row(PROGRAM_FILE, 'Program.<top-level-statements-entry-point>', 0, [site(PROGRAM, 'i.M(5)', 'M')]),
    ]],
    // Disjoint in Roslyn; Impl.Use is listed here too only to show a caller reached both ways.
    [`${LIB_FILE}#${IFOO_M}`, [
      row(LIB_FILE, 'Svc.Run()', RUN, [site(LIB, 'foo.M(1)', 'M')]),
      row(LIB_FILE, 'Impl.Use()', USE, [site(LIB, '{ M(1); }', 'M')]),
    ]],
  ]);
  const { services, resolver } = resolverWith(answers);
  const answer = await resolver.incomingWithStatus(LIB_FILE, IMPL_M);
  assert.deepEqual(services.asked.sort(), [`${LIB_FILE}#${IFOO_M}`, `${LIB_FILE}#${IMPL_M}`].sort());
  const by = Object.fromEntries(answer.callers.map((c) => [c.label, c]));
  assert.deepEqual(Object.keys(by).sort(), ['Impl.Use()', 'Program.cs', 'Svc.Run()']);
  assert.equal(by['Svc.Run()'].via, 'interface');
  assert.equal(by['Svc.Run()'].text, 'through IFoo');
  assert.equal(by['Impl.Use()'].via, undefined, 'reached both ways: unlabelled');
  assert.equal(by['Program.cs'].pos, posOf('App/Program.cs', 'top-level', 'Program.cs'), 'top-level caller: the module row, as the syntax index lists it');
  assert.equal(answer.complete, false, 'through an interface: always incomplete');
  assert.match(String(answer.reason), /implements `IFoo\.M`/);
});

test('an empty answer for an implementing method is incomplete (the empty-answer guard)', async () => {
  const { resolver } = resolverWith(new Map([[`${LIB_FILE}#${IMPL_M}`, []], [`${LIB_FILE}#${IFOO_M}`, []]]), { indexOf: async () => noCrossCheck });
  const answer = await resolver.incomingWithStatus(LIB_FILE, IMPL_M);
  assert.equal(answer.complete, false);
  assert.ok(String(answer.reason).includes(EMPTY_ANSWER_REASON));
  // C7 F1: the guard is a flag on the answer and on the CallerState, so the engine counts
  // the search as failed without reading the reason.
  assert.equal(answer.emptyMayHideFailure, true);
  const cs = await resolver.callerState(LIB_FILE, IMPL_M);
  assert.deepEqual([cs.state, cs.callers.length, cs.emptyMayHideFailure], ['unknown', 0, true]);
  assert.equal(require('../src/engine/caller-contract').searchFailedWithoutCallers(cs), true);
});

test('F1: an implementing method with callers is incomplete through its interface, without the empty-answer flag', async () => {
  const answers = new Map([[`${LIB_FILE}#${IMPL_M}`, [row(LIB_FILE, 'Impl.Use()', USE, [site(LIB, '{ M(1); }', 'M')])]], [`${LIB_FILE}#${IFOO_M}`, []]]);
  const answer = await resolverWith(answers).resolver.incomingWithStatus(LIB_FILE, IMPL_M);
  assert.equal(answer.complete, false);
  assert.equal(answer.emptyMayHideFailure, undefined);
});

test('F1 (review M1): a healthy empty answer is not a failed search: an override, a controller action, test-only callers with tests off, a method-group use; a suspect one is', async () => {
  const WEB = `namespace Web;
public class HomeController : ControllerBase { public int Index() => 1; }
public class Db : DbContext { protected override void OnModelCreating(object b) { } }
public interface IJob { void Run(); }
public class Job : IJob { public void Run() { } }
public class Svc : IJob { public void Run() { } public void Reg() { Map(Run); } static void Map(System.Action a) { } }
public class Calc : IJob { public void Run() { } public void Twice() { Run(); } }
public interface IPing { void Ping(); }
public class Pinger : IPing { public void Ping() { } }
public class UsePing { public void Go(IPing p) { p.Ping(); } }
`;
  const TESTS = `namespace Web.Tests;
public class JobTests { public void T() { new Web.Job().Run(); } }
`;
  const files = { 'Web/Home.cs': WEB, 'Web.Tests/JobTests.cs': TESTS };
  const webFile = abs('Web/Home.cs');
  const testFile = abs('Web.Tests/JobTests.cs');
  const text = (/** @type {string} */ f) => /** @type {Record<string, string>} */ (files)[path.relative(ROOT, f)] ?? null;
  const ix = createCsharpSyntacticIndex(Object.entries(files).map(([p, t]) => ({ path: p, text: t })), { root: ROOT, scope: 'test' });
  const pos = (/** @type {string} */ name, /** @type {string} */ type) => {
    /** @type {number|null} */
    let found = null;
    const walk = (/** @type {any[]} */ list) => { for (const s of list) { if (s.csharp && s.csharp.member === 'method' && s.csharp.decl && s.csharp.decl.name === name && s.csharp.typeName === type) found = s.selectionRange.start; if (s.children) walk(s.children); } };
    walk(/** @type {any[]} */ (csharpOutline(WEB, { fileName: 'Home.cs' })));
    assert.ok(found != null, `${type}.${name}`);
    return /** @type {number} */ (found);
  };
  const [index, onModel, jobRun, svcRun, reg, calcRun, ijobRun] = [pos('Index', 'HomeController'), pos('OnModelCreating', 'Db'), pos('Run', 'Job'), pos('Run', 'Svc'), pos('Reg', 'Svc'), pos('Run', 'Calc'), pos('Run', 'IJob')];
  const [ping, iping] = [pos('Ping', 'Pinger'), pos('Ping', 'IPing')];
  const answers = new Map([
    [`${webFile}#${index}`, []], [`${webFile}#${onModel}`, []], [`${webFile}#${ijobRun}`, []],
    [`${webFile}#${jobRun}`, [{ ...row(testFile, 'JobTests.T()', at(TESTS, 'T()'), [site(TESTS, '.Run()', 'Run')]), test: true }]],
    [`${webFile}#${svcRun}`, [row(webFile, 'Svc.Reg()', reg, [site(WEB, 'Map(Run)', 'Run')])]],
    // Suspect: Roslyn lists nothing, while `Calc.Twice` calls `Run()` directly (F3 adds it),
    // and `UsePing.Go` calls `Ping` through `IPing`, which was asked too.
    [`${webFile}#${calcRun}`, []], [`${webFile}#${ping}`, []], [`${webFile}#${iping}`, []],
  ]);
  const resolver = createHierarchyResolver(/** @type {any} */ (fakeServices(answers)), {
    extras: createCsharpEditorExtras({ readText: text, repoRoot: ROOT, indexOf: async () => ix }),
  });
  const ask = async (/** @type {number} */ p) => resolver.incomingWithStatus(webFile, p, false);
  for (const [what, p] of /** @type {Array<[string, number]>} */ ([['controller action (outside base)', index], ['override', onModel], ['test-only callers, tests off', jobRun], ['method-group use only', svcRun]])) {
    const answer = await ask(p);
    assert.deepEqual([answer.callers.length, answer.complete], [0, false], what);
    assert.ok(String(answer.reason).includes(EMPTY_ANSWER_REASON), `${what}: still not lasting, asked again`);
    assert.equal(answer.emptyMayHideFailure, undefined, `${what}: not a failed search (stays "callers unknown")`);
  }
  assert.ok(String((await ask(svcRun)).reason).includes(VALUE_USE_REASON));
  const suspect = await ask(ping);
  assert.deepEqual([suspect.callers.length, suspect.emptyMayHideFailure], [0, true], 'the index sees a call through the asked interface: suspect');
  const direct = await ask(calcRun);
  assert.deepEqual([direct.callers.map((c) => c.label), direct.emptyMayHideFailure], [['Calc.Twice()'], undefined], 'a direct call Roslyn missed is added (F3), so the answer is not empty');
  // With tests on, the test file's call is evidence too: F3 adds it.
  const jobWithTests = await createHierarchyResolver(/** @type {any} */ (fakeServices(new Map([[`${webFile}#${jobRun}`, []], [`${webFile}#${ijobRun}`, []]]))), {
    extras: createCsharpEditorExtras({ readText: text, repoRoot: ROOT, indexOf: async () => ix }),
  }).incomingWithStatus(webFile, jobRun, true);
  assert.deepEqual([jobWithTests.callers.map((c) => c.label), jobWithTests.emptyMayHideFailure], [['JobTests.T()'], undefined]);
});

test('review FP2: an empty answer whose only calls are under #if, #elif or #else is not a failed search', async () => {
  const SRC = `namespace Net;
public interface IClient { void Send(); }
public class Client : IClient { public void Send() { } public void Flush() { } }
public class Use
{
    public void Run(IClient c, Client d)
    {
#if DEBUG
        System.Console.WriteLine();
#else
        c.Send();
        d.Flush();
#endif
    }
}
`;
  const file = abs('Net/Client.cs');
  const text = (/** @type {string} */ f) => (f === file ? SRC : null);
  const ix = createCsharpSyntacticIndex([{ path: 'Net/Client.cs', text: SRC }], { root: ROOT, scope: 'test' });
  const [send, flush, isend] = [at(SRC, 'Send() { }'), at(SRC, 'Flush()'), at(SRC, 'Send(); }')];
  const answers = new Map([[`${file}#${send}`, []], [`${file}#${flush}`, []], [`${file}#${isend}`, []]]);
  const resolver = createHierarchyResolver(/** @type {any} */ (fakeServices(answers)), {
    extras: createCsharpEditorExtras({ readText: text, repoRoot: ROOT, indexOf: async () => ix }),
  });
  for (const [what, p] of /** @type {Array<[string, number]>} */ ([['through the interface, in #else', send], ['direct, in #else', flush]])) {
    const answer = await resolver.incomingWithStatus(file, p, false);
    assert.equal(answer.callers.length, 0, what);
    assert.equal(answer.emptyMayHideFailure, undefined, `${what}: Roslyn's configuration may compile it out`);
  }
});

test('a plain method with callers is complete; without the index, an instance method is incomplete', async () => {
  const reg = posOf('Lib/Shapes.cs', 'method', 'Reg', 'Handlers');
  const answers = new Map([[`${LIB_FILE}#${USE}`, [row(PROGRAM_FILE, 'Program.<top-level-statements-entry-point>', 0, [])]]]);
  const ok = await resolverWith(answers).resolver.incomingWithStatus(LIB_FILE, USE);
  assert.equal(ok.complete, true, String(ok.reason));
  const noIndex = await resolverWith(answers, { indexOf: async () => null }).resolver.incomingWithStatus(LIB_FILE, USE);
  assert.equal(noIndex.complete, false);
  assert.match(String(noIndex.reason), /syntax index is not available/);
  assert.ok(reg > 0);
});

test('a method group is a value use: its caller is dropped and the answer incomplete', async () => {
  const h = posOf('Lib/Shapes.cs', 'method', 'H', 'Handlers');
  const reg = posOf('Lib/Shapes.cs', 'method', 'Reg', 'Handlers');
  assert.equal(isCsharpCallSite(LIB, site(LIB, 'Map(H)', 'H'), 'H'), false);
  assert.equal(isCsharpCallSite(LIB, site(LIB, '{ M(1); }', 'M'), 'M'), true);
  const { resolver } = resolverWith(new Map([[`${LIB_FILE}#${h}`, [row(LIB_FILE, 'Handlers.Reg()', reg, [site(LIB, 'Map(H)', 'H')])]]]));
  const answer = await resolver.incomingWithStatus(LIB_FILE, h);
  assert.deepEqual(answer.callers, []);
  assert.equal(answer.complete, false);
  assert.ok(String(answer.reason).includes(VALUE_USE_REASON));
});

test('a primary constructor is not asked: the syntax index\'s callers, incomplete', async () => {
  const ctor = posOf('Lib/Shapes.cs', 'primary-constructor', 'Svc');
  const { services, resolver } = resolverWith(new Map());
  const answer = await resolver.incomingWithStatus(LIB_FILE, ctor);
  assert.deepEqual(services.asked, []);
  assert.deepEqual(answer.callers.map((c) => [c.label, c.pos]), [['Program.cs', posOf('App/Program.cs', 'top-level', 'Program.cs')]]);
  assert.equal(answer.complete, false);
  assert.ok(String(answer.reason).startsWith(PRIMARY_CONSTRUCTOR_REASON));
});

test('top-level statements are never asked of Roslyn: not computed', async () => {
  const top = posOf('App/Program.cs', 'top-level', 'Program.cs');
  const { services, resolver } = resolverWith(new Map());
  const state = await resolver.callerState(PROGRAM_FILE, top);
  assert.deepEqual(services.asked, []);
  assert.equal(state.state, 'unknown');
  assert.equal(state.reason, NOT_COMPUTED['top-level']);
});

test('a constructor is asked of Roslyn (not "not computed")', async () => {
  const ctor = posOf('Lib/Shapes.cs', 'constructor', 'Ctor');
  const { services, resolver } = resolverWith(new Map([[`${LIB_FILE}#${ctor}`, [row(LIB_FILE, 'Impl.Use()', USE, [])]]]));
  const answer = await resolver.incomingWithStatus(LIB_FILE, ctor);
  assert.deepEqual(services.asked, [`${LIB_FILE}#${ctor}`]);
  assert.equal(answer.complete, true, String(answer.reason));
  assert.equal(answer.callers.length, 1);
});

test('queries that start together share one session index build', async () => {
  const { sessionIndex } = require('../src/languages/csharp/editor-extras');
  /** @type {string[]} */
  const traces = [];
  const root = path.join(__dirname, '..');
  await Promise.all([sessionIndex(root, (m) => traces.push(m)), sessionIndex(root, (m) => traces.push(m))]);
  assert.equal(traces.filter((t) => /syntax index/.test(t)).length, 1, traces.join('\n'));
});

test('no item at a listed member: the file may not be in a loaded project (not retryable)', async () => {
  const { resolver } = resolverWith(new Map([[`${LIB_FILE}#${USE}`, null]]));
  const answer = await resolver.incomingWithStatus(LIB_FILE, USE);
  assert.equal(answer.complete, false);
  assert.equal(answer.reason, NOT_LOADED_REASON);
  assert.ok(!answer.retryable);
});

// ---- caller rows through the outline (review M1, M2) -----------------------------------------

test('S8: an incomplete answer is lasting for dispatch, value-use, property and primary-constructor reasons; not for a reload or a missing index', async () => {
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  /** @param {Map<string, any[]|null>} answers @param {number} pos @param {any} [extrasOptions] */
  const applied = async (answers, pos, extrasOptions = {}) => {
    const services = /** @type {any} */ (fakeServices(answers));
    const extras = createCsharpEditorExtras({ readText: textOf, repoRoot: ROOT, indexOf: async () => index, ...extrasOptions });
    const query = extras.query(LIB_FILE, pos);
    const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
    const hierarchy = query.isSuppressed() ? /** @type {const} */ ({ ready: true, rows: [] }) : await askAt(LIB_FILE, pos);
    const r = await applyCallerExtras(hierarchy, { extras, query, file: LIB_FILE, pos, withTests: true, askAt });
    assert.ok(!r.stale);
    return { complete: r.answer.complete, reason: r.answer.reason, lasting: r.lasting };
  };
  const empty = await applied(new Map([[`${LIB_FILE}#${IMPL_M}`, []], [`${LIB_FILE}#${IFOO_M}`, []]]), IMPL_M, { indexOf: async () => noCrossCheck });
  // S1: an empty answer may hide a failed query: not lasting (a caller retry asks again).
  assert.ok(String(empty.reason).includes(EMPTY_ANSWER_REASON));
  assert.deepEqual([empty.complete, empty.lasting], [false, false], String(empty.reason));
  const h = posOf('Lib/Shapes.cs', 'method', 'H', 'Handlers');
  const reg = posOf('Lib/Shapes.cs', 'method', 'Reg', 'Handlers');
  const valueUse = await applied(new Map([[`${LIB_FILE}#${h}`, [row(LIB_FILE, 'Handlers.Reg()', reg, [site(LIB, 'Map(H)', 'H')])]]]), h);
  assert.deepEqual([valueUse.complete, valueUse.lasting], [false, true], String(valueUse.reason));
  const doubled = posOf('Lib/Shapes.cs', 'property', 'Doubled', 'Local');
  assert.deepEqual(await applied(new Map([[`${LIB_FILE}#${doubled}`, []]]), doubled), { complete: false, reason: PROPERTY_REASON, lasting: true });
  const ctor = posOf('Lib/Shapes.cs', 'primary-constructor', 'Svc');
  assert.equal((await applied(new Map(), ctor)).lasting, true);
  // Not lasting: the index is missing (S1/S5), or the server reloaded (M4).
  assert.equal((await applied(new Map(), ctor, { indexOf: async () => null })).lasting, false);
  const noIndex = await applied(new Map([[`${LIB_FILE}#${USE}`, []]]), USE, { indexOf: async () => null });
  assert.deepEqual([noIndex.complete, noIndex.lasting], [false, false]);
  const failed = await applied(new Map([[`${LIB_FILE}#${USE}`, []]]), USE, { indexOf: async () => { throw new Error('worker died'); } });
  assert.deepEqual([failed.complete, failed.lasting], [false, false]);
  const reload = await applied(new Map([[`${LIB_FILE}#${IMPL_M}`, []], [`${LIB_FILE}#${IFOO_M}`, []]]), IMPL_M, { serverSteady: () => false });
  assert.deepEqual(reload, { complete: false, reason: SERVER_CHANGED_REASON, lasting: false });
  // A complete answer is not "lasting" (it is cached as complete).
  const ok = await applied(new Map([[`${LIB_FILE}#${USE}`, [row(PROGRAM_FILE, 'Program.<top-level-statements-entry-point>', 0, [])]]]), USE);
  assert.deepEqual([ok.complete, ok.lasting], [true, false]);
});

test('S7a: callers in files outside the repository are counted: an incomplete answer, lasting', async () => {
  const outside = row('/elsewhere/Other.cs', 'Other.Go()', 0, [{ start: 1, end: 2 }]);
  const answers = new Map([[`${LIB_FILE}#${USE}`, [outside, row(PROGRAM_FILE, 'Program.<top-level-statements-entry-point>', 0, [])]]]);
  const { resolver } = resolverWith(answers);
  const answer = await resolver.incomingWithStatus(LIB_FILE, USE);
  assert.equal(answer.complete, false);
  assert.match(String(answer.reason), /1 caller\(s\) in files outside the repository are not listed/);
  assert.deepEqual(answer.callers.map((c) => c.label), ['Program.cs']);
  // A property: its own reason stays, with the count.
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  const doubled = posOf('Lib/Shapes.cs', 'property', 'Doubled', 'Local');
  const services = /** @type {any} */ (fakeServices(new Map([[`${LIB_FILE}#${doubled}`, [outside]]])));
  const extras = createCsharpEditorExtras({ readText: textOf, repoRoot: ROOT, indexOf: async () => index });
  const query = extras.query(LIB_FILE, doubled);
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const r = await applyCallerExtras(await askAt(LIB_FILE, doubled), { extras, query, file: LIB_FILE, pos: doubled, withTests: true, askAt });
  assert.match(String(r.answer.reason), new RegExp(`^${PROPERTY_REASON.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; 1 caller\\(s\\) in files outside`));
  assert.equal(r.lasting, true);
});

test('a failed dispatch lookup is not kept for the analysis: the next query (a caller retry) asks again', async () => {
  let asks = 0;
  const extras = createCsharpEditorExtras({
    readText: textOf, repoRoot: ROOT,
    indexOf: async () => { asks++; if (asks === 1) throw new Error('worker died'); return index; },
  });
  const first = await extras.query(LIB_FILE, IMPL_M).moreCallers?.();
  assert.match(String(first && first.incompleteReason), new RegExp(NO_INDEX_REASON.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(first && first.lasting, undefined);
  // M1: within the same query the failed lookup is shared (no target), never redone.
  assert.deepEqual(await extras.callerTargets?.(LIB_FILE, IMPL_M), []);
  assert.equal(asks, 1);
  const next = extras.query(LIB_FILE, IMPL_M);
  assert.ok((await extras.callerTargets?.(LIB_FILE, IMPL_M) || []).length > 0, 'the next query: the interface member is a target now');
  assert.equal(asks, 2, 'asked again, no clear() between');
  assert.ok(!String((await next.moreCallers?.())?.incompleteReason).startsWith(NO_INDEX_REASON));
  const again = await extras.query(LIB_FILE, IMPL_M).moreCallers?.();
  assert.ok(!String(again && again.incompleteReason).startsWith(NO_INDEX_REASON));
  assert.equal(asks, 2, 'a good answer is kept');
});

test('M1: a lookup that fails once, then succeeds, through applyCallerExtras: the first answer never claims the interface rows and is not lasting; the retry asks the target', async () => {
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  let lookups = 0;
  const flaky = { ...noCrossCheck, dispatchOf: async (/** @type {any} */ q) => { lookups++; if (lookups === 1) throw new Error('rebuilt for another tree state'); return index.dispatchOf(q); } };
  const answers = new Map([[`${LIB_FILE}#${IMPL_M}`, []], [`${LIB_FILE}#${IFOO_M}`, [row(LIB_FILE, 'Svc.Run()', RUN, [site(LIB, 'foo.M(1)', 'M')])]]]);
  const services = /** @type {any} */ (fakeServices(answers));
  const extras = createCsharpEditorExtras({ readText: textOf, repoRoot: ROOT, indexOf: async () => flaky });
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const run = async () => {
    const query = extras.query(LIB_FILE, IMPL_M);
    return applyCallerExtras(await askAt(LIB_FILE, IMPL_M), { extras, query, file: LIB_FILE, pos: IMPL_M, withTests: true, askAt });
  };
  const first = await run();
  assert.deepEqual(services.asked, [`${LIB_FILE}#${IMPL_M}`], 'the interface member was not asked');
  assert.equal(first.answer.complete, false);
  assert.ok(first.lasting !== true, 'a failed lookup is never lasting');
  assert.doesNotMatch(String(first.answer.reason), /implements `IFoo\.M`/);
  assert.match(String(first.answer.reason), /dispatch lookup failed|rebuilt for another tree state/);
  const retry = await run();
  assert.ok(services.asked.includes(`${LIB_FILE}#${IFOO_M}`), 'the retry asks the interface member');
  assert.deepEqual(retry.answer.callers.map((c) => c.label), ['Svc.Run()']);
  assert.match(String(retry.answer.reason), /implements `IFoo\.M`/);
});

test('M1: a caller row is named and placed as the outline member, never with Roslyn\'s qualified name', async () => {
  // Roslyn's form as VS Code labels it: the containing type's full name, then the item's name.
  const answers = new Map([[`${LIB_FILE}#${IMPL_M}`, [row(LIB_FILE, 'Lib.Impl.Impl.Use()', USE, [site(LIB, '{ M(1); }', 'M')])]], [`${LIB_FILE}#${IFOO_M}`, [
    row(LIB_FILE, 'Lib.Svc.Svc.Run()', RUN, [site(LIB, 'foo.M(1)', 'M')]),
  ]]]);
  const answer = await resolverWith(answers, { indexOf: async () => noCrossCheck }).resolver.incomingWithStatus(LIB_FILE, IMPL_M);
  assert.deepEqual(answer.callers.map((c) => [c.label, c.pos]).sort(), [['Impl.Use()', USE], ['Svc.Run()', RUN]]);
  const { collectCsharpSymbols } = require('../src/languages/csharp/provider');
  const keys = collectCsharpSymbols(/** @type {any} */ (csharpOutline(LIB, { fileName: 'Shapes.cs' })), LIB).map((s) => s.label);
  for (const c of answer.callers) assert.ok(keys.includes(c.label), `${c.label} is the changed-row label`);
});

test('M1/M2: a local function and an accessor are their member\'s rows; a row in no member keeps a short name', async () => {
  const twice = posOf('Lib/Shapes.cs', 'method', 'Twice', 'Helper');
  const run = posOf('Lib/Shapes.cs', 'method', 'Run', 'Local');
  const doubled = posOf('Lib/Shapes.cs', 'property', 'Doubled', 'Local');
  const answers = new Map([[`${LIB_FILE}#${twice}`, [
    row(LIB_FILE, 'Lib.Local.Local.F', at(LIB, 'F = Helper'), [site(LIB, 'F = Helper.Twice(2)', 'Twice')]),
    row(LIB_FILE, 'Lib.Local.Local.Inner()', at(LIB, 'Inner() =>'), [site(LIB, '=> Helper.Twice(1)', 'Twice')]),
    row(LIB_FILE, 'Lib.Local.Local.Run()', run, []),
    row(LIB_FILE, 'Lib.Local.Local.Doubled.get', at(LIB, 'get { return'), [site(LIB, 'return Helper.Twice(3)', 'Twice')]),
  ]]]);
  const answer = await resolverWith(answers).resolver.incomingWithStatus(LIB_FILE, twice);
  const by = Object.fromEntries(answer.callers.map((c) => [c.label, c]));
  assert.deepEqual(Object.keys(by).sort(), ['Local.Doubled', 'Local.F', 'Local.Run()']);
  assert.equal(by['Local.Run()'].pos, run, 'the local function is its method');
  assert.equal(by['Local.Run()'].sites, 1, 'the two rows merged, their sites joined');
  assert.equal(by['Local.Doubled'].pos, doubled, 'the accessor is its property, at the property\'s name');
  assert.equal(by['Local.F'].pos, at(LIB, 'F = Helper'), 'no outline member: Roslyn\'s position');
  assert.equal(answer.complete, true, String(answer.reason));
  // Asked at the mapped position, the property is a property: incomplete (calls through a base or interface property).
  const prop = await resolverWith(new Map([[`${LIB_FILE}#${doubled}`, []]])).resolver.incomingWithStatus(LIB_FILE, doubled);
  assert.equal(prop.complete, false);
  assert.equal(prop.reason, PROPERTY_REASON);
});

test('shortCallerName: no namespaces, no parameters', () => {
  assert.equal(shortCallerName('Acme.Tv.TvManager.TvManager.GetChannels(Acme.Model.Tv.ChannelQuery, System.Threading.CancellationToken)'), 'TvManager.GetChannels');
  assert.equal(shortCallerName('N.BaseNfoParser<T>.BaseNfoParser<T>.F'), 'BaseNfoParser<T>.F');
  assert.equal(shortCallerName('N.Box<System.Int32>.Box<System.Int32>.F'), 'Box<Int32>.F');
  assert.equal(shortCallerName('M()'), 'M');
});

// ---- the session index against the current text (review M3) ----------------------------------

test('M3: an interface member that moved since the index was built is not asked: incomplete with a reason', async () => {
  const moved = LIB.replace('public interface IFoo { int M(int x); }', 'public interface IFoo { int Pad(int y); int M(int x); }');
  const old = createCsharpSyntacticIndex([{ path: 'Lib/Shapes.cs', text: LIB }], { root: ROOT, scope: 'test' });
  const implM = at(moved, 'public int M(int x) => x;', 'public int '.length);
  const services = fakeServices(new Map([[`${LIB_FILE}#${implM}`, [row(LIB_FILE, 'Lib.Impl.Impl.Use()', at(moved, 'Use()'), [site(moved, '{ M(1); }', 'M')])]]]));
  const extras = createCsharpEditorExtras({ readText: (f) => (f === LIB_FILE ? moved : textOf(f)), repoRoot: ROOT, indexOf: async () => old });
  const answer = await createHierarchyResolver(/** @type {any} */ (services), { extras }).incomingWithStatus(LIB_FILE, implM);
  assert.deepEqual(services.asked, [`${LIB_FILE}#${implM}`], 'the stale position (now `Pad`) is not asked');
  assert.equal(answer.complete, false);
  assert.ok(String(answer.reason).includes(STALE_TARGET_REASON), String(answer.reason));
});

test('M3: by name among overloads is ambiguous: no target, a reason (never complete)', async () => {
  const before = 'namespace L;\npublic interface IBar { void M(int x); }\npublic class Two : IBar\n{\n    public void M(string s) { }\n    public void M(int x) { }\n}\n';
  const after = before.replace('{\n    public void M(string', '{\n    public void Pad() { }\n    public void M(string');
  const file = abs('L/Two.cs');
  const idx = createCsharpSyntacticIndex([{ path: 'L/Two.cs', text: before }], { root: ROOT, scope: 'test' });
  const mInt = at(after, 'M(int x) { }');
  const direct = idx.dispatchOf({ file, pos: mInt, name: 'M', className: 'Two' });
  assert.deepEqual(direct && direct.targets, []);
  assert.match(String(direct && direct.reasons), /2 members named `M`/);
  const services = fakeServices(new Map([[`${file}#${mInt}`, []]]));
  const extras = createCsharpEditorExtras({ readText: (f) => (f === file ? after : null), repoRoot: ROOT, indexOf: async () => idx });
  const answer = await createHierarchyResolver(/** @type {any} */ (services), { extras }).incomingWithStatus(file, mInt);
  assert.equal(answer.complete, false);
  assert.match(String(answer.reason), /2 members named `M`/);
});

const GEN = `namespace G;
public sealed class User { } public sealed class Order { }
public interface IRepo<T> { void Save(T item); }
public interface IFoo { void Run(int a); }
public sealed class Multi : IRepo<User>, IRepo<Order> { public void Save(User u) { } public void Save(Order o) { } }
public sealed class Ex : IFoo { void IFoo.Run(int a) { } }
public sealed class Wrap<T> : IRepo<T> { void IRepo<T>.Save(T item) { } }
sealed class U
{
    void A(IRepo<User> u) { u.Save(null); }
    void B(IRepo<Order> o, Multi m) { o.Save(null); m.Save(new Order()); }
    void C(IFoo f) { f.Run(1); }
}
`;
const GEN_FILE = abs('G/Gen.cs');
const genIndex = createCsharpSyntacticIndex([{ path: 'G/Gen.cs', text: GEN }], { root: ROOT, scope: 'test' });
/** @param {Map<string, any[]|null>} answers @param {string} [text] the file's current text */
function genResolver(answers, text = GEN) {
  const services = fakeServices(answers);
  const extras = createCsharpEditorExtras({ readText: (f) => (f === GEN_FILE ? text : null), repoRoot: ROOT, indexOf: async () => genIndex });
  return { services, resolver: createHierarchyResolver(/** @type {any} */ (services), { extras }) };
}

test('S3: a generic interface member is not asked; the index\'s calls through it are labelled rows (the CLI\'s), always incomplete', async () => {
  const saveOrder = at(GEN, 'Save(Order o)');
  const bPos = at(GEN, 'B(IRepo<Order>');
  // Roslyn at `Multi.Save(Order)`: the direct call `m.Save(…)` only.
  const { services, resolver } = genResolver(new Map([[`${GEN_FILE}#${saveOrder}`, [row(GEN_FILE, 'G.U.B(G.IRepo<G.Order>, G.Multi)', bPos, [site(GEN, 'm.Save(', 'Save')])]]]));
  const answer = await resolver.incomingWithStatus(GEN_FILE, saveOrder);
  assert.deepEqual(services.asked, [`${GEN_FILE}#${saveOrder}`], 'no position asked at `IRepo<T>.Save`');
  assert.deepEqual(answer.callers.map((c) => [c.label, c.via, c.text]), [['U.B(IRepo, Multi)', undefined, undefined]], 'reached directly too: the direct row');
  assert.equal(answer.complete, false);
  assert.match(String(answer.reason), /implements `IRepo.Save` of a generic interface: calls through it are listed as "through `IRepo`"/);
  // The other instantiation's overload: its row comes from the index alone, as the CLI's.
  const saveUser = at(GEN, 'Save(User u)');
  const user = await genResolver(new Map([[`${GEN_FILE}#${saveUser}`, []]])).resolver.incomingWithStatus(GEN_FILE, saveUser);
  const cli = genIndex.callersOfWithStatus({ file: GEN_FILE, pos: saveUser, name: 'Save' }).callers;
  assert.deepEqual(user.callers.map((c) => [c.label, c.pos, c.via, c.text]), cli.map((c) => [c.label, c.pos, c.via, c.text]));
  assert.deepEqual(user.callers.map((c) => [c.label, c.text]), [['U.A(IRepo)', 'through IRepo']]);
  assert.equal(user.complete, false);
  // A row where the current text has no member any more is not listed: a reason.
  const moved = GEN.replace('    void A(IRepo<User> u)', '    void Pad() { }\n    void A(IRepo<User> u)');
  const stale = await genResolver(new Map([[`${GEN_FILE}#${saveUser}`, []]]), moved).resolver.incomingWithStatus(GEN_FILE, saveUser);
  assert.deepEqual(stale.callers, []);
  assert.match(String(stale.reason), /1 caller\(s\) through a generic interface are not where the C# syntax index has them/);
});

test('S3 (PR 2 review S5): a generic-method caller and a caller in a nested type match the outline\'s labels: listed, never "stale"', async () => {
  const text = `namespace G;
public sealed class User { }
public interface IRepo<T> { void Save(T item); }
public sealed class Repo : IRepo<User> { public void Save(User u) { } }
sealed class U
{
    void D<X>(IRepo<User> u, X x) { u.Save(null); }
    public sealed class In { void E(IRepo<User> u) { u.Save(null); } }
}
`;
  const file = abs('G/Nested.cs');
  const ix = createCsharpSyntacticIndex([{ path: 'G/Nested.cs', text }], { root: ROOT, scope: 'test' });
  const save = at(text, 'Save(User u)');
  const services = fakeServices(new Map([[`${file}#${save}`, []]]));
  const extras = createCsharpEditorExtras({ readText: (f) => (f === file ? text : null), repoRoot: ROOT, indexOf: async () => ix });
  const answer = await createHierarchyResolver(/** @type {any} */ (services), { extras }).incomingWithStatus(file, save);
  const cli = ix.callersOfWithStatus({ file, pos: save, name: 'Save' }).callers;
  assert.equal(cli.length, 2);
  assert.deepEqual(answer.callers.map((c) => [c.label, c.pos]).sort(), cli.map((c) => [c.label, c.pos]).sort());
  assert.doesNotMatch(String(answer.reason), /not where the C# syntax index has them/);
});

test('S7b (PR 2 fixes review M2): the harness\'s stdio services skip and list unreadable callers, and skip their own copies uncounted, as the editor does', async (t) => {
  const { languageServicesOver } = require('./lsp-harness/harness-languages');
  const { createStdioServerServices } = require('./lsp-harness/stdio-server-services');
  const { applyCallerExtras, queryHierarchy, unreadableReason } = require('../src/languages/callers-from-hierarchy');
  const { createJavaEditorExtras } = require('../src/languages/java/editor-extras');
  const { pathToFileURL } = require('node:url');
  const os = require('node:os');
  const fs = require('node:fs');
  const here = __filename;
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-stdio-'));
  t.after(() => fs.rmSync(scratchDir, { recursive: true, force: true }));
  const copy = path.join(scratchDir, 'base-x', 'Copy.cs');
  fs.mkdirSync(path.dirname(copy));
  fs.writeFileSync(copy, 'class Copy {}\n');
  const r = { start: { line: 0, character: 1 }, end: { line: 0, character: 3 } };
  const from = (/** @type {string} */ uri) => ({ from: { uri, name: 'Go', detail: 'N.C', kind: 6, range: r, selectionRange: r }, fromRanges: [r] });
  const missing = pathToFileURL(path.join(path.dirname(here), 'no-such-file.cs')).href;
  const ghost = pathToFileURL(path.join(path.dirname(here), 'jdt.ls-java-project', 'src', 'T.java')).href;
  const server = createStdioServerServices({ repo: path.dirname(here), command: process.execPath, args: ['-e', ''], languageId: 'csharp', scratchDir });
  t.after(() => server.client.proc.kill());
  const listed = [from(pathToFileURL(here).href), from('roslyn-source-generated://x/Gen.g.cs'), from(missing), from(missing), from(pathToFileURL(copy).href), from(ghost)];
  /** @type {any} */ (server.client).request = async () => listed;
  const services = languageServicesOver(server, { repoRoot: path.dirname(here) });
  const answer = /** @type {any} */ (await services.incomingCalls({ raw: {} }));
  assert.deepEqual(answer.rows.map((/** @type {any} */ x) => [x.file, x.label, x.pos, x.sites]), [[here, 'N.C.Go', 1, 1]]);
  assert.deepEqual(answer.unreadable, ['roslyn-source-generated://x/Gen.g.cs', fileURLToPathOf(missing), fileURLToPathOf(missing), fileURLToPathOf(ghost)]);
  assert.equal(server.skippedCallers(), 1, 'the base-side copy under scratchDir: skipped, not listed');
  // Composed: distinct documents are counted; Java's extras leave jdtls' default-project copy out.
  const hierarchy = await queryHierarchy(/** @type {any} */ ({ prepareCallHierarchy: async () => [{ raw: {} }], incomingCalls: services.incomingCalls }), { file: here, side: 'head' }, 0);
  const base = { query: null, file: here, pos: 0, withTests: true };
  const plain = await applyCallerExtras(hierarchy, { ...base, extras: null });
  assert.equal(plain.stale ? null : plain.answer.reason, unreadableReason(3));
  const java = await applyCallerExtras(hierarchy, { ...base, extras: createJavaEditorExtras() });
  assert.equal(java.stale ? null : java.answer.reason, unreadableReason(2));
  assert.equal(java.stale ? null : java.lasting, false, 'Java does not opt in: not lasting (S3)');
});

/** @param {string} uri */
function fileURLToPathOf(uri) { return require('node:url').fileURLToPath(uri); }

test('S4: an explicit implementation is not asked itself; its interface member is (the stale check passes), labelled', async () => {
  const exRun = at(GEN, 'Run(int a) { }');
  const ifooRun = at(GEN, 'Run(int a); }');
  const cPos = at(GEN, 'C(IFoo f)');
  const { services, resolver } = genResolver(new Map([[`${GEN_FILE}#${ifooRun}`, [row(GEN_FILE, 'G.U.C(G.IFoo)', cPos, [site(GEN, 'f.Run(1)', 'Run')])]]]));
  const answer = await resolver.incomingWithStatus(GEN_FILE, exRun);
  assert.deepEqual(services.asked, [`${GEN_FILE}#${ifooRun}`], 'the explicit member itself is suppressed');
  assert.deepEqual(answer.callers.map((c) => [c.label, c.via, c.text]), [['U.C(IFoo)', 'interface', 'through IFoo']]);
  assert.equal(answer.complete, false);
  assert.match(String(answer.reason), /an explicit implementation of `IFoo.Run`/);
  assert.doesNotMatch(String(answer.reason), /no call-hierarchy item|STALE|not where the C# syntax index has it/);
  // Its interface member answers nothing: incomplete (an empty answer can hide a failure).
  const empty = await genResolver(new Map([[`${GEN_FILE}#${ifooRun}`, []]])).resolver.callerState(GEN_FILE, exRun);
  assert.equal(empty.state, 'unknown');
  assert.ok(String(empty.reason).includes(EMPTY_ANSWER_REASON));
  // Explicit and generic (`void IRepo<T>.Save(T)`): no Roslyn query at all, the index's rows.
  const wrapSave = at(GEN, 'Save(T item) { }');
  const g = genResolver(new Map());
  const wrap = await g.resolver.incomingWithStatus(GEN_FILE, wrapSave);
  assert.deepEqual(g.services.asked, []);
  assert.deepEqual(wrap.callers.map((c) => [c.label, c.text]), [['U.A(IRepo)', 'through IRepo'], ['U.B(IRepo, Multi)', 'through IRepo']]);
  assert.equal(wrap.complete, false);
  assert.doesNotMatch(String(wrap.reason), /returned no callers/);
});

test('M3: the session index is rebuilt after an uncommitted edit (same HEAD)', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { sessionIndex, recheckSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'it-cs-index-')));
  try {
    const git = (/** @type {string[]} */ args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'A.cs'), 'namespace N;\npublic class A { public void M() { } }\n');
    git(['init', '-q']);
    git(['add', '-A']);
    git(['commit', '-qm', 'base']);
    /** @type {string[]} */
    const traces = [];
    const trace = (/** @type {string} */ m) => traces.push(m);
    const builds = () => traces.filter((t) => /index for dispatch built/.test(t)).length;
    const first = await sessionIndex(dir, trace);
    recheckSessionIndexes();
    assert.equal(await sessionIndex(dir, trace), first, 'nothing changed: the same index');
    const edited = 'namespace N;\npublic class A\n{\n    public void Pad() { M(); }\n    public void M() { }\n}\n';
    fs.writeFileSync(path.join(dir, 'A.cs'), edited);
    recheckSessionIndexes();
    const second = await sessionIndex(dir, trace);
    assert.notEqual(second, first);
    assert.equal(builds(), 2, traces.join('\n'));
    const target = { file: path.join(dir, 'A.cs'), pos: edited.indexOf('M() { }'), name: 'M', className: 'A' };
    assert.deepEqual((await second.callersOfWithStatus(target)).callers.map((/** @type {any} */ c) => c.label), ['A.Pad()'], 'the edit is in the index');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the provider's probe (C-D3 as C0b changed it) ------------------------------------------

const BASE = 'namespace N;\npublic class A\n{\n    public int Run(int a) { return 1; }\n}\n';
const HEAD = 'namespace N;\npublic class A\n{\n    public int Run(int a, string b) { return 2; }\n}\n';
const ctxWith = (/** @type {any} */ hooks, /** @type {string[]} */ warnings) => /** @type {any} */ ({
  repo: '/nowhere', files: [{ path: 'src/A.cs', status: 'modified' }],
  baseTexts: new Map([['src/A.cs', BASE]]), headTexts: new Map([['src/A.cs', HEAD]]),
  changedRanges: { 'src/A.cs': [[4, 4]] }, deletions: {},
  warnings, unanalysable: new Map(), notAnalysedFiles: new Map(), report: () => {}, hooks,
  unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [{ path: 'src/A.cs', text: HEAD }],
});

test('no provider → the syntax path with a note, asked again at the next analysis', async () => {
  let probes = 0;
  const provider = createCsharpProvider({ load: async () => { probes++; return { ok: false, reason: 'the C# extension (ms-dotnettools.csharp) is not installed' }; } });
  const editorResolver = { kind: 'editor' };
  const hooks = { services: {}, makeResolver: () => editorResolver };
  for (let n = 0; n < 2; n++) {
    /** @type {string[]} */
    const warnings = [];
    const answer = await provider.prepare(ctxWith(hooks, warnings));
    assert.equal(answer.units.length, 1);
    assert.notEqual(answer.units[0].resolver, editorResolver);
    assert.equal(/** @type {any} */ (answer.units[0].resolver).callersLowerBound, true, 'the syntax index');
    assert.ok(warnings.some((w) => w.startsWith(NO_HIERARCHY_NOTE)), warnings.join('\n'));
  }
  assert.equal(probes, 2, 'a negative answer is asked again');
});

test('a positive probe is kept: the editor\'s resolver, the outline\'s members', async () => {
  let probes = 0;
  const provider = createCsharpProvider({ load: async () => { probes++; return { ok: true }; } });
  const editorResolver = { kind: 'editor' };
  const hooks = { services: {}, makeResolver: () => editorResolver };
  for (let n = 0; n < 2; n++) {
    /** @type {string[]} */
    const warnings = [];
    const answer = await provider.prepare(ctxWith(hooks, warnings));
    assert.equal(answer.units[0].resolver, editorResolver);
    assert.deepEqual(answer.units[0].changed.map((/** @type {any} */ c) => c.key), ['A.Run(int)']);
    assert.ok(!warnings.some((w) => w.startsWith(NO_HIERARCHY_NOTE)));
  }
  assert.equal(probes, 1);
  // Without services (the CLI) the syntax path, never the probe.
  const cli = await provider.prepare(ctxWith({}, []));
  assert.equal(/** @type {any} */ (cli.units[0].resolver).callersLowerBound, true);
  assert.equal(probes, 1);
});

test('M4: a server state change after a positive probe: the next analysis probes again; answers meanwhile are incomplete', async () => {
  let probes = 0;
  let changes = 0;
  const provider = createCsharpProvider({ load: async () => { probes++; return { ok: true }; }, serverChanges: () => changes });
  const editorResolver = { kind: 'editor' };
  const hooks = { services: {}, makeResolver: () => editorResolver };
  await provider.prepare(ctxWith(hooks, []));
  const extras = /** @type {NonNullable<typeof provider.editorCallers>} */ (provider.editorCallers)(/** @type {any} */ ({ trace: () => {}, repoRoot: ROOT, services: {}, ts: null }));
  const twice = posOf('Lib/Shapes.cs', 'method', 'Twice', 'Helper');
  const query = extras.query(LIB_FILE, twice);
  changes++; // the server reloads its projects (state 2) during the analysis
  const more = query.moreCallers ? await query.moreCallers() : null;
  assert.equal(more && more.incompleteReason, SERVER_CHANGED_REASON);
  await provider.prepare(ctxWith(hooks, []));
  assert.equal(probes, 2, 'asked again after the change');
  await provider.prepare(ctxWith(hooks, []));
  assert.equal(probes, 2, 'no change since: kept');
});

/** A fake C# extension: `exports.initializationFinished` resolves when `finish()` is called. */
function fakeExtension({ active = true } = {}) {
  /** @type {() => void} */
  let finish = () => {};
  const done = new Promise((resolve) => { finish = () => resolve(undefined); });
  const ext = {
    isActive: active, activated: 0,
    async activate() { ext.activated++; ext.isActive = true; },
    exports: { initializationFinished: () => done },
  };
  return { ext, finish: () => finish() };
}

test('S6: an installed but inactive C# extension is activated, then waited for', async () => {
  const { editorCsharpProbe } = require('../src/languages/csharp/provider');
  const { ext, finish } = fakeExtension({ active: false });
  const tracker = createServerStateTracker();
  const probing = editorCsharpProbe(5000, tracker, { getExtension: () => ext });
  await new Promise((r) => setImmediate(r));
  assert.equal(ext.activated, 1);
  finish();
  assert.deepEqual(await probing, { ok: true });
  assert.deepEqual(await editorCsharpProbe(5000, tracker, { getExtension: () => null }), { ok: false, reason: 'the C# extension (ms-dotnettools.csharp) is not installed' });
});

test('S6: an aborted analysis rejects as cancelled, never "no"; an aborted-before signal too', async () => {
  const { editorCsharpProbe } = require('../src/languages/csharp/provider');
  const { isAnalysisCancelled } = require('../src/engine/cancellation');
  const { ext } = fakeExtension();
  const controller = new AbortController();
  const probing = editorCsharpProbe(5000, createServerStateTracker(), { getExtension: () => ext, signal: controller.signal });
  await new Promise((r) => setImmediate(r));
  controller.abort();
  await assert.rejects(probing, (e) => isAnalysisCancelled(e));
  await assert.rejects(editorCsharpProbe(5000, createServerStateTracker(), { getExtension: () => ext, signal: controller.signal }), (e) => isAnalysisCancelled(e));
  // Through the provider: a cancelled prepare rejects, with no syntactic fallback.
  const { editorCsharpLoad } = require('../src/languages/csharp/provider');
  const provider = createCsharpProvider({ load: () => editorCsharpLoad(createServerStateTracker(), { getExtension: () => ext }), deadlineMs: 5000 });
  const second = new AbortController();
  const hooks = { services: {}, makeResolver: () => ({}) };
  const preparing = provider.prepare({ ...ctxWith(hooks, []), signal: second.signal });
  await new Promise((r) => setImmediate(r));
  second.abort();
  await assert.rejects(preparing, (e) => isAnalysisCancelled(e));
});

test('S6/M2: one load across sequential analyses: an aborted one leaves it running; past its deadline the next fall back at once; a later yes is used; a state change starts another', async () => {
  const { createFakeClock } = require('./fake-clock');
  const { isAnalysisCancelled } = require('../src/engine/cancellation');
  const clock = createFakeClock();
  let loads = 0;
  let changes = 0;
  /** @type {Array<(a: any) => void>} */
  const resolvers = [];
  const provider = createCsharpProvider({ load: () => { loads++; return new Promise((resolve) => { resolvers.push(resolve); }); }, serverChanges: () => changes, deadlineMs: 1000, clock });
  const editorResolver = { kind: 'editor' };
  const hooks = { services: {}, makeResolver: () => editorResolver };
  const flush = () => new Promise((r) => setImmediate(r));
  /** @param {string[]} warnings @param {AbortSignal} [signal] */
  const prepareWith = (warnings, signal) => provider.prepare({ ...ctxWith(hooks, warnings), ...(signal ? { signal } : {}) });
  const stillLoading = (/** @type {string[]} */ w) => w.some((x) => x.startsWith(NO_HIERARCHY_NOTE) && x.includes(STILL_LOADING_REASON));
  // 1: aborted after 400 ms (the session aborts it for a new run); the load keeps running.
  const c1 = new AbortController();
  const first = prepareWith([], c1.signal);
  await flush();
  await clock.advance(400);
  c1.abort();
  await assert.rejects(first, (e) => isAnalysisCancelled(e));
  // 2: the same load, for the rest of its deadline only (600 ms), then the syntax path.
  /** @type {string[]} */
  const w2 = [];
  let secondDone = false;
  const second = prepareWith(w2).then((a) => { secondDone = true; return a; });
  await flush();
  await clock.advance(599);
  await flush();
  assert.equal(secondDone, false);
  await clock.advance(1);
  const a2 = await second;
  assert.equal(loads, 1, 'one load');
  assert.equal(/** @type {any} */ (a2.units[0].resolver).callersLowerBound, true);
  assert.ok(w2.some((x) => x.includes('timed out after 1000 ms')), w2.join('\n'));
  // 3, 4: past the deadline, at once, with the note; no new load.
  for (let n = 0; n < 2; n++) {
    /** @type {string[]} */
    const w = [];
    const a = await prepareWith(w);
    assert.equal(/** @type {any} */ (a.units[0].resolver).callersLowerBound, true);
    assert.ok(stillLoading(w), w.join('\n'));
  }
  assert.equal(loads, 1);
  // The load answers yes later: the next analysis uses it.
  resolvers[0]({ ok: true });
  await flush();
  const a5 = await prepareWith([]);
  assert.equal(a5.units[0].resolver, editorResolver);
  assert.equal(loads, 1);
  // A state change after the yes: a new load, with its own deadline.
  changes++;
  const sixth = prepareWith([]);
  await flush();
  assert.equal(loads, 2);
  resolvers[1]({ ok: true });
  assert.equal((await sixth).units[0].resolver, editorResolver);
});

test('S6/M2: a load still going past its deadline is replaced after a state change; a "no" is asked again', async () => {
  const { createFakeClock } = require('./fake-clock');
  const clock = createFakeClock();
  let loads = 0;
  let changes = 0;
  /** @type {Array<(a: any) => void>} */
  const resolvers = [];
  const provider = createCsharpProvider({ load: () => { loads++; return new Promise((resolve) => { resolvers.push(resolve); }); }, serverChanges: () => changes, deadlineMs: 1000, clock });
  const hooks = { services: {}, makeResolver: () => ({ kind: 'editor' }) };
  const flush = () => new Promise((r) => setImmediate(r));
  const first = provider.prepare(ctxWith(hooks, []));
  await flush();
  await clock.advance(1000);
  await first;
  changes++;
  const second = provider.prepare(ctxWith(hooks, []));
  await flush();
  assert.equal(loads, 2, 'a state change since: a new load');
  resolvers[1]({ ok: false, reason: 'the C# extension is not active' });
  await second;
  const third = provider.prepare(ctxWith(hooks, []));
  await flush();
  assert.equal(loads, 3, 'a "no" is asked again');
  resolvers[2]({ ok: true });
  await third;
});

test('S1 (PR 2 fixes review): state changes during the wait (the activated server starting) keep the one load and its deadline; after its timeout the next analyses fall back at once', async () => {
  const { createFakeClock } = require('./fake-clock');
  const { isAnalysisCancelled } = require('../src/engine/cancellation');
  const clock = createFakeClock();
  let loads = 0;
  let changes = 0;
  const provider = createCsharpProvider({ load: () => { loads++; return new Promise(() => {}); }, serverChanges: () => changes, deadlineMs: 1000, clock });
  const hooks = { services: {}, makeResolver: () => ({ kind: 'editor' }) };
  const flush = () => new Promise((r) => setImmediate(r));
  // 1: "started" and "loading" arrive while it waits; aborted at 400 ms.
  const c1 = new AbortController();
  const first = provider.prepare({ ...ctxWith(hooks, []), signal: c1.signal });
  await flush();
  changes += 2;
  await clock.advance(400);
  c1.abort();
  await assert.rejects(first, (e) => isAnalysisCancelled(e));
  // 2: the same load, for the rest of its deadline only; another event meanwhile.
  let secondDone = false;
  const second = provider.prepare(ctxWith(hooks, [])).then(() => { secondDone = true; });
  await flush();
  changes++;
  await clock.advance(599);
  await flush();
  assert.equal(secondDone, false);
  await clock.advance(1);
  await second;
  assert.equal(loads, 1, 'one load, its deadline not reset');
  // 3 sequential analyses after the timeout, no state change since: at once, no new load.
  for (let n = 0; n < 3; n++) {
    /** @type {string[]} */
    const w = [];
    await provider.prepare(ctxWith(hooks, w));
    assert.ok(w.some((x) => x.includes(STILL_LOADING_REASON)), w.join('\n'));
  }
  assert.equal(loads, 1);
});

test('M4: the state tracker waits for "loaded" after a reload, not the one-shot initial load', async () => {
  const tracker = createServerStateTracker();
  /** @type {(e: { state: number }) => void} */
  let fire = () => {};
  tracker.subscribe({ experimental: { languageServerEvents: { onServerStateChange: (/** @type {any} */ f) => { fire = f; } } } });
  let initial = 0;
  const initialLoad = async () => { initial++; };
  await tracker.loaded(initialLoad);
  assert.equal(initial, 1, 'no state reported yet: the extension\'s initialisation answers');
  fire({ state: 2 });
  let done = false;
  const wait = tracker.loaded(initialLoad).then(() => { done = true; });
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false, 'loading: not trusted');
  assert.equal(initial, 1, 'the one-shot promise is not asked while loading');
  fire({ state: 3 });
  await wait;
  assert.equal(done, true);
  assert.equal(tracker.changes, 2);
});

// ---- the session index in its worker (S1, S2, S5) -------------------------------------------

/** A committed repository holding FILES; removed by the caller. */
function csharpRepo() {
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'it-cs-worker-')));
  for (const [rel, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const git = (/** @type {string[]} */ args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: dir, stdio: 'ignore' });
  git(['init', '-q']);
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/**
 * A fake worker: `answer(message)` gives `{ value }`, `{ error }`, `'exit'`, `'error'` or
 * nothing (never answers); `{ value, delay }` answers after `delay` ms. `messages`: what it got.
 * @param {(message: any) => any} answer
 */
function fakeWorker(answer) {
  const { EventEmitter } = require('node:events');
  const w = Object.assign(new EventEmitter(), {
    terminated: false,
    /** @type {any[]} */
    messages: [],
    ref() {}, unref() {},
    async terminate() { w.terminated = true; },
    postMessage(/** @type {any} */ message) {
      w.messages.push(message);
      const out = answer(message);
      setTimeout(() => {
        if (w.terminated) return;
        if (out === 'exit') w.emit('exit', 1);
        else if (out === 'error') w.emit('error', new Error('worker crashed'));
        else if (out) w.emit('message', { id: message.id, value: out.value, error: out.error });
      }, (out && out.delay) || 0);
    },
  });
  return w;
}

const BUILT = { built: true, files: 2, bytes: 10, size: 2, ms: 1, heapMb: 1, heapPeakMb: 2, reason: null };
/** A counting fake worker factory: `workers` made, each answering with `answer`. @param {(message: any) => any} answer */
function fakeWorkers(answer) {
  /** @type {any[]} */
  const workers = [];
  return { workers, builds: () => workers.flatMap((w) => w.messages).filter((m) => m.kind === 'build').length, makeWorker: () => { const w = fakeWorker(answer); workers.push(w); return w; } };
}
/** Edits Lib/Shapes.cs in `dir` (a new tree state). @param {string} dir @param {string} text */
const editLib = (dir, text) => require('node:fs').writeFileSync(path.join(dir, 'Lib/Shapes.cs'), text);

const IMPL_ARG = (/** @type {string} */ dir) => ({ file: path.join(dir, 'Lib/Shapes.cs'), pos: IMPL_M, name: 'M', className: 'Impl' });
const CTOR_ARG = (/** @type {string} */ dir) => ({ file: path.join(dir, 'Lib/Shapes.cs'), pos: posOf('Lib/Shapes.cs', 'primary-constructor', 'Svc'), name: 'Svc', className: 'Svc' });

test('S2: the worker\'s answers equal the in-thread index\'s; build, files and heap traced', async () => {
  const { sessionIndex } = require('../src/languages/csharp/editor-extras');
  const { indexRepositoryWithin } = require('../src/languages/csharp/provider');
  const { makeGit } = require('../src/engine/git');
  const repo = csharpRepo();
  try {
    /** @type {string[]} */
    const traces = [];
    const viaWorker = await sessionIndex(repo.dir, (m) => traces.push(m));
    const local = indexRepositoryWithin(repo.dir, makeGit(repo.dir), { maxFiles: 10, maxBytes: 1024 * 1024 }).index;
    assert.ok(local);
    assert.match(traces.join('\n'), /built in \d+ms in its worker \(2 of 2 file\(s\), \d+ MiB; worker heap peak \d+ MiB, \d+ MiB after\)/);
    const plain = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(await viaWorker.dispatchOf(IMPL_ARG(repo.dir)), plain(local.dispatchOf(IMPL_ARG(repo.dir))));
    assert.equal((await viaWorker.dispatchOf(IMPL_ARG(repo.dir))).targets.length, 1, 'IFoo.M');
    const ctor = await viaWorker.callersOfWithStatus(CTOR_ARG(repo.dir));
    assert.deepEqual(ctor, plain(local.callersOfWithStatus(CTOR_ARG(repo.dir))));
    assert.ok(ctor.callers.length >= 1, 'new Svc(i)');
    const direct = await viaWorker.directCallersOf(IMPL_ARG(repo.dir));
    assert.deepEqual(direct, plain(local.directCallersOf(IMPL_ARG(repo.dir))));
    assert.deepEqual(direct.map((/** @type {any} */ c) => c.label).sort(), ['Impl.Use()', 'Program.cs'], 'F3: direct callers only');
    // Review S5/S8/S6: the bounded cross-check query and the load check's type, as in-thread.
    const missArg = { ...IMPL_ARG(repo.dir), seen: [], withTests: true, cap: 1 };
    const miss = await viaWorker.missedCallersOf(missArg);
    assert.deepEqual(miss, plain(local.missedCallersOf(missArg)));
    assert.equal(miss.rows.length + miss.more, 2);
    assert.deepEqual(await viaWorker.typeForLoadCheck({ file: IMPL_ARG(repo.dir).file }), plain(local.typeForLoadCheck({ file: IMPL_ARG(repo.dir).file })));
  } finally {
    repo.done();
  }
});

test('S1: past the editor\'s bound, no index: every method says why, with both numbers', async () => {
  const { sessionIndex } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    const indexOf = () => sessionIndex(repo.dir, () => {}, { maxFiles: 1 });
    await assert.rejects(indexOf(), /2 C# file\(s\), [\d.]+ MiB, over the editor's bound of 1 files or 96 MiB/);
    const file = path.join(repo.dir, 'Lib/Shapes.cs');
    const services = fakeServices(new Map([[`${file}#${IMPL_M}`, []]]));
    const extras = createCsharpEditorExtras({ readText: (f) => textOf(abs(path.relative(repo.dir, f))), repoRoot: repo.dir, indexOf });
    const resolver = createHierarchyResolver(/** @type {any} */ (services), { extras });
    const answer = await resolver.incomingWithStatus(file, IMPL_M);
    assert.equal(answer.complete, false);
    assert.ok(String(answer.reason).startsWith(NO_INDEX_REASON), String(answer.reason));
    assert.match(String(answer.reason), /2 C# file\(s\).*bound of 1 files/);
    const ctor = await resolver.incomingWithStatus(file, CTOR_ARG(repo.dir).pos);
    assert.equal(ctor.complete, false);
    assert.match(String(ctor.reason), /primary constructor.*not available \(the repository has 2 C# file\(s\)/);
  } finally {
    repo.done();
  }
});

test('S5: a worker that fails, times out or dies mid-lookup: a reason, incomplete (never rejected, never complete)', async () => {
  const { sessionIndex, LOOKUP_FAILED_REASON } = require('../src/languages/csharp/editor-extras');
  const built = { value: { built: true, files: 2, bytes: 10, size: 2, ms: 1, heapMb: 1, reason: null } };
  const cases = [
    { name: 'crash at build', answer: () => 'error', expect: /worker failed: worker crashed/ },
    { name: 'timeout at build', answer: () => null, expect: /did not answer within 30 ms/ },
    { name: 'death at lookup', answer: (/** @type {any} */ m) => (m.kind === 'build' ? built : 'exit'), expect: /exited \(1\)/ },
    { name: 'throw in lookup', answer: (/** @type {any} */ m) => (m.kind === 'build' ? built : { error: 'boom' }), expect: /boom/ },
  ];
  for (const c of cases) {
    const repo = csharpRepo();
    try {
      /** @type {any[]} */
      const workers = [];
      const options = { makeWorker: () => { const w = fakeWorker(c.answer); workers.push(w); return w; }, buildMs: 30, queryMs: 30 };
      const file = path.join(repo.dir, 'Lib/Shapes.cs');
      const services = fakeServices(new Map([[`${file}#${IMPL_M}`, []]]));
      const extras = createCsharpEditorExtras({ readText: (f) => textOf(abs(path.relative(repo.dir, f))), repoRoot: repo.dir, indexOf: () => sessionIndex(repo.dir, () => {}, options) });
      const resolver = createHierarchyResolver(/** @type {any} */ (services), { extras });
      const answer = await resolver.incomingWithStatus(file, IMPL_M);
      assert.equal(answer.complete, false, c.name);
      assert.match(String(answer.reason), c.expect, c.name);
      if (c.name.endsWith('lookup')) assert.ok(String(answer.reason).startsWith(LOOKUP_FAILED_REASON), String(answer.reason));
      else assert.ok(String(answer.reason).startsWith(NO_INDEX_REASON), String(answer.reason));
      const ctor = await resolver.incomingWithStatus(file, CTOR_ARG(repo.dir).pos);
      assert.equal(ctor.complete, false, c.name);
      assert.match(String(ctor.reason), /primary constructor/, c.name);
      if (c.name !== 'throw in lookup') assert.ok(workers[0].terminated, `${c.name}: the worker is terminated`);
    } finally {
      repo.done();
    }
  }
});

test('S2: a worker that cannot start: the index is built in this thread within the CLI\'s bound', async () => {
  const { sessionIndex } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    /** @type {string[]} */
    const traces = [];
    const idx = await sessionIndex(repo.dir, (m) => traces.push(m), { makeWorker: () => { throw new Error('no threads'); } });
    assert.match(traces.join('\n'), /could not start: no threads; building the syntax index in this thread within the CLI's bound/);
    assert.equal((await idx.dispatchOf(IMPL_ARG(repo.dir))).targets.length, 1);
  } finally {
    repo.done();
  }
});

test('S2: disposing ends the workers; the next lookup starts another', async () => {
  const { sessionIndex, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    const { workers, makeWorker } = fakeWorkers(() => ({ value: BUILT }));
    await sessionIndex(repo.dir, () => {}, { makeWorker });
    disposeSessionIndexes();
    assert.ok(workers[0].terminated);
    await sessionIndex(repo.dir, () => {}, { makeWorker });
    assert.equal(workers.length, 2);
    disposeSessionIndexes();
  } finally {
    repo.done();
  }
});

test('S2: a dispose during the tree-state check starts no worker; the build rejects', async () => {
  const { sessionIndex, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    const { workers, makeWorker } = fakeWorkers(() => ({ value: BUILT }));
    const pending = sessionIndex(repo.dir, () => {}, { makeWorker });
    disposeSessionIndexes();
    await assert.rejects(pending, /disposed/);
    assert.equal(workers.length, 0);
  } finally {
    repo.done();
  }
});

test('S2: one repository at a time: indexing another terminates the previous worker', async () => {
  const { sessionIndex, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const a = csharpRepo();
  const b = csharpRepo();
  try {
    const { workers, makeWorker } = fakeWorkers(() => ({ value: BUILT }));
    await sessionIndex(a.dir, () => {}, { makeWorker });
    await sessionIndex(b.dir, () => {}, { makeWorker });
    assert.deepEqual(workers.map((w) => w.terminated), [true, false]);
    disposeSessionIndexes();
  } finally {
    a.done();
    b.done();
  }
});

test('S1: a failed build is remembered for its tree state and retried at the next one; a dead worker is rebuilt', async () => {
  const { sessionIndex, recheckSessionIndexes, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    let crash = true;
    const fakes = fakeWorkers((m) => (m.kind !== 'build' ? 'exit' : crash ? 'error' : { value: BUILT }));
    const options = { makeWorker: fakes.makeWorker };
    await assert.rejects(sessionIndex(repo.dir, () => {}, options), /worker crashed/);
    recheckSessionIndexes();
    await assert.rejects(sessionIndex(repo.dir, () => {}, options), /worker crashed/, 'the same state: the failure, remembered');
    assert.equal(fakes.builds(), 1, 'not rebuilt');
    crash = false;
    editLib(repo.dir, `${LIB}\n// edited\n`);
    recheckSessionIndexes();
    const idx = await sessionIndex(repo.dir, () => {}, options);
    assert.equal(fakes.builds(), 2, 'a new tree state: built again');
    await assert.rejects(idx.dispatchOf(IMPL_ARG(repo.dir)), /exited \(1\)/);
    recheckSessionIndexes();
    await sessionIndex(repo.dir, () => {}, options);
    assert.equal(fakes.builds(), 3, 'the worker died: rebuilt at the next analysis');
    assert.equal(fakes.workers.length, 3);
    disposeSessionIndexes();
  } finally {
    repo.done();
  }
});

test('S1: past the bound is remembered for the tree state (no second build)', async () => {
  const { sessionIndex, recheckSessionIndexes, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    const fakes = fakeWorkers(() => ({ value: { ...BUILT, size: 0, reason: 'over the bound' } }));
    await assert.rejects(sessionIndex(repo.dir, () => {}, { makeWorker: fakes.makeWorker }), /over the bound/);
    recheckSessionIndexes();
    await assert.rejects(sessionIndex(repo.dir, () => {}, { makeWorker: fakes.makeWorker }), /over the bound/);
    assert.equal(fakes.builds(), 1);
    disposeSessionIndexes();
  } finally {
    repo.done();
  }
});

test('S2: a query of an earlier build is not posted behind a newer build (its deadline cannot kill it)', async () => {
  const { sessionIndex, recheckSessionIndexes, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const repo = csharpRepo();
  try {
    let slow = false;
    const fakes = fakeWorkers((m) => (m.kind === 'build' ? { value: BUILT, delay: slow ? 120 : 0 } : { value: { targets: [], reasons: [] } }));
    const options = { makeWorker: fakes.makeWorker, queryMs: 30 };
    const first = await sessionIndex(repo.dir, () => {}, options);
    slow = true;
    editLib(repo.dir, `${LIB}\n// edited\n`);
    recheckSessionIndexes();
    const second = sessionIndex(repo.dir, () => {}, options);
    while (fakes.builds() < 2) await new Promise((r) => setTimeout(r, 2));
    await assert.rejects(first.dispatchOf(IMPL_ARG(repo.dir)), /rebuilt for another tree state/);
    const idx = await second;
    assert.deepEqual(await idx.dispatchOf(IMPL_ARG(repo.dir)), { targets: [], reasons: [] });
    assert.equal(fakes.workers.length, 1, 'the worker was not killed');
    assert.ok(!fakes.workers[0].messages.some((/** @type {any} */ m) => m.kind === 'dispatchOf' && m.state !== fakes.workers[0].messages[1].state));
    disposeSessionIndexes();
  } finally {
    repo.done();
  }
});

test('S2: the in-thread fallback is refused above its bound; options are range-checked', async () => {
  const { sessionIndex, disposeSessionIndexes } = require('../src/languages/csharp/editor-extras');
  const { createCsharpIndexPool } = require('../src/languages/csharp/index-pool');
  const repo = csharpRepo();
  try {
    const options = { makeWorker: () => { throw new Error('no threads'); }, fallbackBound: { maxFiles: 1, maxBytes: 1024 * 1024 } };
    await assert.rejects(sessionIndex(repo.dir, () => {}, options), /2 C# file\(s\), [\d.]+ MiB, over the bound of an index built without its worker of 1 files/);
    disposeSessionIndexes();
    await assert.rejects(sessionIndex(repo.dir, () => {}, { maxFiles: 0 }), RangeError);
    assert.throws(() => createCsharpIndexPool(repo.dir, { queryMs: 0 }), RangeError);
    assert.throws(() => createCsharpIndexPool(repo.dir, { heapMb: 100000 }), RangeError);
    disposeSessionIndexes();
  } finally {
    repo.done();
  }
});

// ---- C7 F3: Roslyn's answer cross-checked with the syntax index ------------------------------

// A plain static method with direct callers in two other files (one a test file), a same-arity
// overload called with an argument the index cannot type, and a method-group use.
const F3_FILES = {
  'Lib/Calc.cs': `namespace Lib;
public static class Calc
{
    public static int Add(int a, int b) => a + b;
    public static int Pick(int x) => x;
    public static int Pick(string s) => 0;
    public static void Local() { Add(1, 2); }
}
`,
  'App/Use.cs': `namespace App;
using Lib;
public class Use
{
    public int Go() => Calc.Add(1, 2);
    public int Maybe(Unknown u) => Calc.Pick(u.Value);
    public System.Func<int, int, int> Group() => Calc.Add;
}
`,
  'Tests/CalcTests.cs': `namespace Tests;
using Lib;
public class CalcTests { public void Adds() { Calc.Add(2, 3); } }
`,
};
const f3Abs = (/** @type {string} */ rel) => path.join(ROOT, rel);
const f3Text = (/** @type {string} */ file) => /** @type {Record<string, string>} */ (F3_FILES)[path.relative(ROOT, file)] ?? null;
const f3Index = createCsharpSyntacticIndex(Object.entries(F3_FILES).map(([p, text]) => ({ path: p, text })), { root: ROOT, scope: 'test' });
const CALC = f3Abs('Lib/Calc.cs');
const USE_FILE = f3Abs('App/Use.cs');
const TESTS_FILE = f3Abs('Tests/CalcTests.cs');
/** The name position of method `name` of `typeName` in `rel` (the `nth` overload). */
const f3Pos = (/** @type {string} */ rel, /** @type {string} */ name, /** @type {string} */ typeName, nth = 0) => {
  /** @type {number[]} */
  const found = [];
  const walk = (/** @type {any[]} */ list) => {
    for (const s of list) {
      if (s.csharp && s.csharp.member === 'method' && s.csharp.decl && s.csharp.decl.name === name && s.csharp.typeName === typeName) found.push(s.selectionRange.start);
      if (s.children) walk(s.children);
    }
  };
  walk(/** @type {any[]} */ (csharpOutline(/** @type {string} */ (f3Text(f3Abs(rel))), { fileName: path.basename(rel) })));
  assert.ok(found.length > nth, `${rel}: no method ${name}`);
  return found[nth];
};
const ADD = f3Pos('Lib/Calc.cs', 'Add', 'Calc');
const LOCAL = f3Pos('Lib/Calc.cs', 'Local', 'Calc');
const GO = f3Pos('App/Use.cs', 'Go', 'Use');
const ADDS = f3Pos('Tests/CalcTests.cs', 'Adds', 'CalcTests');
/** A Roslyn row with one call of `Add` at `needle`. */
const f3Row = (/** @type {string} */ file, /** @type {string} */ label, /** @type {number} */ pos, /** @type {string} */ needle) => {
  const text = /** @type {string} */ (f3Text(file));
  const s0 = text.indexOf(needle) + needle.indexOf('Add');
  return { file, label, pos, test: file === TESTS_FILE, sites: 1, callSites: [{ start: s0, end: s0 + 3 }] };
};
const LOCAL_ROW = f3Row(CALC, 'Lib.Calc.Calc.Local()', LOCAL, '{ Add(1, 2)');
const GO_ROW = f3Row(USE_FILE, 'App.Use.Use.Go()', GO, 'Calc.Add(1, 2)');
const ADDS_ROW = f3Row(TESTS_FILE, 'Tests.CalcTests.CalcTests.Adds()', ADDS, 'Calc.Add(2, 3)');

/** Roslyn's faked answer for `Calc.Add`, applied as the editor applies it. */
async function f3Answer(/** @type {any[]} */ rows, { withTests = true, indexOf = async () => /** @type {any} */ (f3Index) } = {}) {
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  const services = /** @type {any} */ (fakeServices(new Map([[`${CALC}#${ADD}`, rows]])));
  /** @type {string[]} */
  const traces = [];
  const extras = createCsharpEditorExtras({ readText: f3Text, repoRoot: ROOT, indexOf, trace: (m) => traces.push(m) });
  const query = extras.query(CALC, ADD);
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const r = await applyCallerExtras(await askAt(CALC, ADD), { extras, query, file: CALC, pos: ADD, withTests, askAt });
  if (r.stale) throw new Error('not stale here');
  return { ...r, traces };
}

test('F3: the index\'s direct callers leave out labelled, same-arity ambiguous and method-group uses', () => {
  const pick = f3Pos('Lib/Calc.cs', 'Pick', 'Calc');
  assert.match(String(f3Index.callersOfWithStatus({ file: CALC, pos: pick, name: 'Pick', className: 'Calc' }).incompleteReason), /match several overloads/);
  assert.deepEqual(f3Index.directCallersOf({ file: CALC, pos: pick }), [], 'an ambiguous call is no direct caller');
  assert.deepEqual(f3Index.directCallersOf({ file: CALC, pos: ADD }).map((c) => c.label).sort(), ['Calc.Local()', 'CalcTests.Adds()', 'Use.Go()'], 'no row for the method group in Use.Group');
  // Through an interface: Svc.Run calls IFoo.M, a labelled row for Impl.M, not a direct caller.
  assert.deepEqual(index.directCallersOf({ file: LIB_FILE, pos: IMPL_M }).map((c) => c.label).sort(), ['Impl.Use()', 'Program.cs']);
  assert.deepEqual(index.directCallersOf({ file: LIB_FILE, pos: IMPL_M + 1 }), [], 'no fallback by name');
});

test('F3: an answer missing callers the index found has them added, incomplete and not lasting, with the notice', async () => {
  // Roslyn answered from the open file only (its projects did not load): Calc.Local.
  const r = await f3Answer([LOCAL_ROW]);
  assert.deepEqual(r.answer.callers.map((c) => c.label).sort(), ['Calc.Local()', 'CalcTests.Adds()', 'Use.Go()']);
  assert.equal(r.answer.complete, false);
  assert.equal(r.answer.reason, SERVER_MISSED_REASON);
  assert.equal(r.answer.notice, SERVER_MISSED_NOTICE);
  assert.match(SERVER_MISSED_NOTICE, /`dotnet`\) is not on PATH/);
  assert.equal(r.lasting, false, 'a later load is asked again');
  assert.equal(r.answer.emptyMayHideFailure, undefined);
  assert.match(r.traces.join('\n'), /lacks 2 direct caller\(s\) the syntax index found, in 2 file\(s\)/);
  const go = r.answer.callers.find((c) => c.label === 'Use.Go()');
  assert.deepEqual([go?.pos, go?.via, go?.test], [GO, undefined, false]);
  // Nothing from Roslyn at all: the index's callers, with the same reason.
  const empty = await f3Answer([]);
  assert.deepEqual([empty.answer.callers.length, empty.answer.complete, empty.answer.reason], [3, false, SERVER_MISSED_REASON]);
  // Through the resolver: the CallerState keeps the notice; callers found, so no failed search.
  const services = fakeServices(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW]]]));
  const extras = createCsharpEditorExtras({ readText: f3Text, repoRoot: ROOT, indexOf: async () => /** @type {any} */ (f3Index) });
  const cs = await createHierarchyResolver(/** @type {any} */ (services), { extras }).callerState(CALC, ADD);
  assert.deepEqual([cs.state, cs.complete, cs.notice, cs.callers.length], ['resolved', false, SERVER_MISSED_NOTICE, 3]);
  assert.equal(require('../src/engine/caller-contract').searchFailedWithoutCallers(cs), false);
});

test('F3: an answer with a caller in every file the index has one in is unchanged and complete', async () => {
  const r = await f3Answer([LOCAL_ROW, GO_ROW, ADDS_ROW]);
  assert.deepEqual([r.answer.complete, r.answer.reason, r.answer.notice], [true, undefined, undefined]);
  assert.deepEqual(r.answer.callers.map((c) => c.label).sort(), ['Calc.Local()', 'CalcTests.Adds()', 'Use.Go()']);
  // Without tests: the test caller is neither listed nor a miss.
  const prod = await f3Answer([LOCAL_ROW, GO_ROW], { withTests: false });
  assert.deepEqual([prod.answer.complete, prod.answer.callers.length], [true, 2]);
});

test('F3: no index, a failed lookup or an index row the text no longer has: no cross-check', async () => {
  const none = await f3Answer([LOCAL_ROW], { indexOf: async () => null });
  assert.deepEqual(none.answer.callers.map((c) => c.label), ['Calc.Local()']);
  assert.equal(none.answer.notice, undefined);
  assert.doesNotMatch(String(none.answer.reason), /missed callers/);
  const failing = { ...f3Index, missedCallersOf: async () => { throw new Error('deadline'); } };
  const failed = await f3Answer([LOCAL_ROW], { indexOf: async () => /** @type {any} */ (failing) });
  assert.deepEqual([failed.answer.complete, failed.answer.callers.length, failed.answer.notice], [true, 1, undefined]);
  assert.match(failed.traces.join('\n'), /no cross-check of Lib\/Calc\.cs@\d+ with the syntax index: deadline/);
  // The index places Use.Go elsewhere than the current text has it (an older build): not counted.
  const moved = { ...f3Index, missedCallersOf: (/** @type {any} */ arg) => { const r = f3Index.missedCallersOf(arg); return { ...r, rows: r.rows.map((c) => (c.file === USE_FILE ? { ...c, pos: c.pos + 1 } : c)) }; } };
  const stale = await f3Answer([LOCAL_ROW, ADDS_ROW], { indexOf: async () => /** @type {any} */ (moved) });
  assert.deepEqual([stale.answer.complete, stale.answer.callers.length], [true, 2]);
});

test('F3 (review S4): a call inside an `#if`/`#elif`/`#else` region is never a miss; one outside is', () => {
  const files = {
    'Lib/Calc.cs': `namespace Lib;
public static class Calc { public static int Add(int a, int b) => a + b; }
`,
    'App/Cond.cs': `namespace App;
using Lib;
public class Cond
{
    public void Debug()
    {
#if DEBUG
        Log();
#else
        Calc.Add(1, 2);
#endif
    }
    public void Framework()
    {
#if !NET8_0_OR_GREATER
        Calc.Add(3, 4);
#elif NET9_0
        Calc.Add(5, 6);
#endif
    }
    public void Active()
    {
#if NETSTANDARD2_0 || !NETSTANDARD2_0
        Calc.Add(7, 8);
#endif
    }
    public void Plain() { Calc.Add(9, 10); }
    static void Log() { }
}
`,
  };
  const ix = createCsharpSyntacticIndex(Object.entries(files).map(([p, text]) => ({ path: p, text })), { root: ROOT, scope: 'test' });
  const add = files['Lib/Calc.cs'].indexOf('Add(');
  assert.deepEqual(ix.directCallersOf({ file: abs('Lib/Calc.cs'), pos: add }).map((c) => c.label), ['Cond.Plain()'],
    'the #else branch, the #if !SYMBOL branch, the #elif branch and an active #if branch are all left out');
});

// Review S5, S6, S8, FP3: the same files with four projects; Samples is outside the solution
// (the solution file lists Lib, App and Tests), so the server never lists a caller there.
const S5_FILES = {
  ...F3_FILES,
  'Samples/Demo.cs': `namespace Samples;
using Lib;
public class Demo { public int Show() => Calc.Add(4, 5); }
`,
};
const s5Index = createCsharpSyntacticIndex(Object.entries(S5_FILES).map(([p, text]) => ({ path: p, text })), {
  root: ROOT, scope: 'test', projects: ['Lib/Lib.csproj', 'App/App.csproj', 'Tests/Tests.csproj', 'Samples/Samples.csproj'], solutions: [['Lib', 'App', 'Tests']],
});
const s5Text = (/** @type {string} */ file) => /** @type {Record<string, string>} */ (S5_FILES)[path.relative(ROOT, file)] ?? null;

/** Roslyn's faked answers by `file#pos`, applied as the editor applies them, through one extras. */
function s5Extras(/** @type {any} */ options = {}) {
  /** @type {string[]} */
  const traces = [];
  const extras = createCsharpEditorExtras({ readText: s5Text, repoRoot: ROOT, indexOf: async () => /** @type {any} */ (s5Index), trace: (m) => traces.push(m), ...options });
  const ask = async (/** @type {Map<string, any[]>} */ answers, /** @type {string} */ file, /** @type {number} */ pos, withTests = true) => {
    const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
    const services = /** @type {any} */ (fakeServices(answers));
    const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
    const r = await applyCallerExtras(await askAt(file, pos), { extras, query: extras.query(file, pos), file, pos, withTests, askAt });
    if (r.stale) throw new Error('not stale here');
    return r;
  };
  return { extras, ask, traces };
}
const S5_SHOW = (() => { const t = S5_FILES['Samples/Demo.cs']; return t.indexOf('Show'); })();

test('F3 (review S5, FP3): a caller in a project no solution file lists with the method\'s is not a miss; one in a project of the solution is, whatever order the answers came in', async () => {
  const { ask, traces } = s5Extras();
  // Roslyn lists Lib's, App's and the test's callers, not the sample's: complete.
  const all = await ask(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW, GO_ROW, ADDS_ROW]]]), CALC, ADD);
  assert.deepEqual([all.answer.complete, all.answer.callers.length], [true, 3]);
  assert.match(traces.join('\n'), /1 direct caller\(s\) of Lib\/Calc\.cs@\d+ the syntax index found are in projects no solution file lists with its project/);
  assert.ok(S5_SHOW > 0);
  // Roslyn lists Lib's own caller only, as the first answer of a fresh analysis: App and
  // Tests are in the solution, so a partial load (they failed) is caught (FP3 (i)).
  const { ask: ask2 } = s5Extras();
  const local = await ask2(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW]]]), CALC, ADD);
  assert.deepEqual([local.answer.complete, local.answer.callers.length, local.answer.notice], [false, 3, SERVER_MISSED_NOTICE]);
  // A changed method of a project no solution file lists: the server answers its file alone;
  // nothing is counted as missed (S5's residual).
  const out = s5Index.missedCallersOf({ file: abs('Samples/Demo.cs'), pos: S5_SHOW, seen: [] });
  assert.deepEqual([out.rows.length, out.unloaded], [0, 0]);
});

test('F3 (review S6): once an answer records a miss, every later C# answer of the analysis is incomplete with that reason and asks for the review notice; clear() ends it', async () => {
  const { extras, ask } = s5Extras();
  const answers = new Map([[`${CALC}#${ADD}`, [LOCAL_ROW, GO_ROW, ADDS_ROW]], [`${USE_FILE}#${GO}`, []]]);
  assert.equal((await ask(answers, CALC, ADD)).answer.complete, true);
  // Asked again, Roslyn leaves out App's caller: a miss.
  const missed = await ask(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW, ADDS_ROW]]]), CALC, ADD);
  assert.deepEqual([missed.answer.complete, missed.answer.notice, missed.answer.languageWide], [false, SERVER_MISSED_NOTICE, SERVER_MISSED_REASON]);
  const later = await ask(answers, USE_FILE, GO);
  assert.equal(later.answer.complete, false, 'a later answer with nothing missed of its own');
  assert.match(String(later.answer.reason), new RegExp(`^${SERVER_MISSED_REASON.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.deepEqual([later.answer.notice, later.answer.languageWide, later.lasting], [SERVER_MISSED_NOTICE, SERVER_MISSED_REASON, false]);
  extras.clear();
  assert.equal((await ask(answers, USE_FILE, GO)).answer.complete, true, 'the next analysis starts clean');
});

test('review FP5: a caller retry run starts without the first run\'s miss, and a query of an earlier run records none', async () => {
  const { extras, ask } = s5Extras();
  const answers = new Map([[`${USE_FILE}#${GO}`, []]]);
  await ask(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW, ADDS_ROW]]]), CALC, ADD);
  assert.equal((await ask(answers, USE_FILE, GO)).answer.complete, false, 'the miss holds for the run');
  /** @type {any} */ (extras).beginRetry();
  assert.equal((await ask(answers, USE_FILE, GO)).answer.complete, true, 'the retry run decides afresh');
  // A query of the run before `clear()` that answers after it: it records no miss.
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  const services = /** @type {any} */ (fakeServices(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW, ADDS_ROW]]])));
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const oldQuery = extras.query(CALC, ADD);
  const raw = await askAt(CALC, ADD);
  extras.clear();
  await applyCallerExtras(raw, { extras, query: oldQuery, file: CALC, pos: ADD, withTests: true, askAt });
  assert.equal((await ask(answers, USE_FILE, GO)).answer.complete, true, 'the new run is not flagged by the old query');
});

test('F3 (review S6, FP1): the load check asks once per load for a type of another project of the solution; a definite miss flags every C# answer, no answer is no verdict; Refresh asks again', async () => {
  const GO_ANSWER = new Map([[`${USE_FILE}#${GO}`, []]]);
  /** @param {any} reply @param {{ key?: number|null }} [o] */
  const run = (reply, { key = 1 } = {}) => {
    /** @type {string[]} */
    const asked = [];
    const services = { workspaceSymbols: async (/** @type {string} */ q) => { asked.push(q); return typeof reply === 'function' ? reply(q) : reply; } };
    return { asked, ...s5Extras({ services, loadKey: () => key }) };
  };
  // The type asked for: one declared once, in a project of the solution other than App.
  const t = s5Index.typeForLoadCheck({ file: USE_FILE });
  assert.ok(t && !['App', 'Samples'].includes(t.project), JSON.stringify(t));
  // Seen: complete, one request for two answers, and for the next analysis of the load.
  const seen = run((/** @type {string} */ q) => [{ name: q, file: /** @type {any} */ (t).file }]);
  assert.equal((await seen.ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  assert.equal((await seen.ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  seen.extras.clear();
  assert.equal((await seen.ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  assert.deepEqual(seen.asked, [/** @type {any} */ (t).name]);
  assert.match(seen.traces.join('\n'), /load check passed/);
  // Not seen (only the open file's symbols): every answer incomplete, with the notice.
  /** @type {any} */
  let reply = [];
  const blind = run(() => reply);
  const a = (await blind.ask(GO_ANSWER, USE_FILE, GO)).answer;
  assert.deepEqual([a.complete, a.reason, a.notice, a.languageWide], [false, LOAD_CHECK_REASON, SERVER_MISSED_NOTICE, LOAD_CHECK_REASON]);
  assert.match(blind.traces.join('\n'), /load check FAILED/);
  // Refresh (`clear()`) drops the failed verdict: asked again, now seen.
  reply = [{ name: /** @type {any} */ (t).name, file: /** @type {any} */ (t).file }];
  blind.extras.clear();
  assert.equal((await blind.ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  assert.equal(blind.asked.length, 2);
  // No answer (failed, timed out) or no load to check: no verdict.
  assert.equal((await run(null).ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  const none = run([], { key: null });
  assert.equal((await none.ask(GO_ANSWER, USE_FILE, GO)).answer.complete, true);
  assert.deepEqual(none.asked, []);
});

test('review FP1: the load check never picks a type of a project outside the solution or under #if; with none safe it is skipped', async () => {
  const files = {
    'benchmarks/Bench/BenchRunner.cs': 'namespace Bench;\npublic class BenchRunner { }\n',
    'src/App/Home.cs': 'namespace App;\npublic class Home { public void Go() { } }\n',
    'src/Lib/Attributes/IsExternalInit.cs': 'namespace System.Runtime.CompilerServices;\n#if !NET5_0_OR_GREATER\ninternal static class IsExternalInit { }\n#endif\n',
    'src/Lib/Library.cs': 'namespace Lib;\npublic class Library { }\n',
  };
  const projects = ['benchmarks/Bench/Bench.csproj', 'src/App/App.csproj', 'src/Lib/Lib.csproj'];
  const make = (/** @type {any} */ o) => createCsharpSyntacticIndex(Object.entries(files).map(([p, text]) => ({ path: p, text })), { root: ROOT, scope: 'test', projects, ...o });
  const home = abs('src/App/Home.cs');
  // The opened solution lists App and Lib; Bench sorts first but is outside it, and the
  // polyfill is compiled out where NET5_0_OR_GREATER is defined.
  assert.equal(make({ solutions: [['src/App', 'src/Lib']] }).typeForLoadCheck({ file: home })?.name, 'Library');
  // No solution file: a project App references.
  assert.equal(make({ projectRefs: { 'src/App': ['src/Lib'] } }).typeForLoadCheck({ file: home })?.name, 'Library');
  // No solution file and no reference, or App outside every solution: skipped, not failed.
  assert.equal(make({}).typeForLoadCheck({ file: home }), null);
  assert.equal(make({ solutions: [['benchmarks/Bench', 'src/Lib']] }).typeForLoadCheck({ file: home }), null);
  // Through the extras: no type, no request, no verdict.
  const ix = make({});
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const traces = [];
  const extras = createCsharpEditorExtras({
    readText: (f) => /** @type {any} */ (files)[path.relative(ROOT, f)] ?? null, repoRoot: ROOT, indexOf: async () => /** @type {any} */ (ix), trace: (m) => traces.push(m),
    services: { workspaceSymbols: async (q) => { asked.push(q); return []; } }, loadKey: () => 1,
  });
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  const go = files['src/App/Home.cs'].indexOf('Go(');
  const services = /** @type {any} */ (fakeServices(new Map([[`${home}#${go}`, []]])));
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const r = await applyCallerExtras(await askAt(home, go), { extras, query: extras.query(home, go), file: home, pos: go, withTests: true, askAt });
  assert.equal(!r.stale && r.answer.languageWide, undefined);
  assert.deepEqual(asked, []);
  assert.match(traces.join('\n'), /load check skipped/);
});

test('review FP2: the empty-answer check counts no call in a project outside the solution or under #else', () => {
  const files = {
    'Lib/Client.cs': 'namespace Lib;\npublic interface IClient { void Send(); }\npublic class Client : IClient { public void Send() { } }\n',
    'Samples/Demo.cs': 'namespace Samples;\nusing Lib;\npublic class Demo { public void Show(IClient c) { c.Send(); } }\n',
    'App/Use.cs': 'namespace App;\nusing Lib;\npublic class Use\n{\n    public void Run(IClient c)\n    {\n#if DEBUG\n        System.Console.WriteLine();\n#else\n        c.Send();\n#endif\n    }\n}\n',
  };
  const make = (/** @type {string[][]} */ solutions) => createCsharpSyntacticIndex(Object.entries(files).map(([p, text]) => ({ path: p, text })), {
    root: ROOT, scope: 'test', projects: ['Lib/Lib.csproj', 'Samples/Samples.csproj', 'App/App.csproj'], solutions,
  });
  const arg = { file: abs('Lib/Client.cs'), pos: files['Lib/Client.cs'].indexOf('Send() { }'), name: 'Send', className: 'Client', askedInterface: true, withTests: true };
  assert.equal(make([['Lib', 'App']]).seesCallsOf(arg), false, 'Samples is outside the solution; App\'s call is under #else');
  assert.equal(make([['Lib', 'App', 'Samples']]).seesCallsOf(arg), true, 'with Samples in the solution, its call is evidence');
  assert.equal(make([['Lib', 'App', 'Samples']]).seesCallsOf({ ...arg, askedInterface: false }), false, 'a call through an interface not asked');
});

test('review FP4: Windows paths in another case or with other separators still match the index\'s files', () => {
  const { sameFilePath } = require('../src/languages/csharp/editor-extras');
  const root = 'C:\\repo';
  const ix = createCsharpSyntacticIndex(Object.entries(F3_FILES).map(([p, text]) => ({ path: p, text })), {
    root, scope: 'test', projects: ['Lib/Lib.csproj', 'App/App.csproj', 'Tests/Tests.csproj'], solutions: [['Lib', 'App', 'Tests']],
  });
  // The editor's rows: a lower-case drive letter and backslashes; git's root: `C:`.
  const found = ix.missedCallersOf({ file: 'c:\\repo\\Lib\\Calc.cs', pos: ADD, seen: ['c:\\repo\\Lib\\Calc.cs', 'c:\\repo\\App\\Use.cs'] });
  assert.deepEqual(found.rows.map((r) => r.label), ['CalcTests.Adds()'], 'only the unseen test caller, no duplicate of a seen one');
  assert.equal(sameFilePath('c:\\repo\\Lib\\Calc.cs', 'C:\\repo/Lib/Calc.cs'), true);
  assert.equal(sameFilePath('/repo/Lib/Calc.cs', '/repo/lib/calc.cs'), process.platform === 'win32');
});

test('F3 (review S8): the cross-check reads at most MAX_CROSS_CHECK_ROWS rows and says how many more it did not check', async () => {
  const n = MAX_CROSS_CHECK_ROWS + 5;
  const files = { 'Lib/Calc.cs': F3_FILES['Lib/Calc.cs'] };
  for (let i = 0; i < n; i++) /** @type {any} */ (files)[`Lib/U${String(i).padStart(3, '0')}.cs`] = `namespace Lib;\npublic class U${i} { public int Go() => Calc.Add(${i}, 1); }\n`;
  const ix = createCsharpSyntacticIndex(Object.entries(files).map(([p, text]) => ({ path: p, text })), { root: ROOT, scope: 'test' });
  const found = ix.missedCallersOf({ file: CALC, pos: ADD, seen: [CALC], cap: MAX_CROSS_CHECK_ROWS });
  assert.deepEqual([found.rows.length, found.more], [MAX_CROSS_CHECK_ROWS, 5], 'Calc.Local is seen; 205 others, 200 returned');
  /** @type {string[]} */
  const read = [];
  const extras = createCsharpEditorExtras({
    readText: (f) => { read.push(f); return /** @type {any} */ (files)[path.relative(ROOT, f)] ?? null; }, repoRoot: ROOT, indexOf: async () => /** @type {any} */ (ix),
  });
  const { queryHierarchy, applyCallerExtras } = require('../src/languages/callers-from-hierarchy');
  const services = /** @type {any} */ (fakeServices(new Map([[`${CALC}#${ADD}`, [LOCAL_ROW]]])));
  const askAt = (/** @type {string} */ f, /** @type {number} */ p) => queryHierarchy(services, { file: f, side: 'head' }, p);
  const r = await applyCallerExtras(await askAt(CALC, ADD), { extras, query: extras.query(CALC, ADD), file: CALC, pos: ADD, withTests: true, askAt });
  assert.equal(r.stale ? -1 : r.answer.callers.length, MAX_CROSS_CHECK_ROWS + 1);
  assert.match(String(!r.stale && r.answer.reason), /\(5 more caller\(s\) it found were not checked\)/);
  assert.ok(new Set(read).size <= MAX_CROSS_CHECK_ROWS + 1, 'outlines read only for the rows checked');
});

test('review FP1/FP3: the projects each solution file lists (.sln, .slnx, .slnf) and each project\'s references', () => {
  const { projectFacts } = require('../src/languages/csharp/provider');
  const texts = {
    'All.sln': 'Project("{FAE04EC0}") = "App", "src\\App\\App.csproj", "{1}"\nProject("{2150E333}") = "Items", "Items", "{2}"\n',
    'eng/Bench.sln': 'Project("{FAE04EC0}") = "Bench", "..\\benchmarks\\Bench\\Bench.csproj", "{3}"\n',
    'Core.slnx': '<Solution>\n  <Project Path="src/Lib/Lib.csproj" />\n  <Project Path="src/App/App.csproj" />\n</Solution>\n',
    'Web.slnf': JSON.stringify({ solution: { path: 'Core.slnx', projects: ['src\\App\\App.csproj'] } }),
    'src/App/App.csproj': '<Project><ItemGroup><ProjectReference Include="..\\Lib\\Lib.csproj" /><ProjectReference Include="$(Root)\\X.csproj" /></ItemGroup></Project>',
    'src/Lib/Lib.csproj': '<Project />',
    'benchmarks/Bench/Bench.csproj': '<Project><ItemGroup><ProjectReference Include="../../src/Lib/Lib.csproj" /></ItemGroup></Project>',
  };
  const projects = ['src/App/App.csproj', 'src/Lib/Lib.csproj', 'benchmarks/Bench/Bench.csproj'];
  const facts = projectFacts(projects, Object.keys(texts), (rel) => /** @type {any} */ (texts)[rel] ?? null);
  assert.deepEqual(facts.solutions, [['src/App'], ['benchmarks/Bench'], ['src/Lib', 'src/App'], ['src/App']]);
  assert.deepEqual(facts.projectRefs, { 'src/App': ['src/Lib'], 'benchmarks/Bench': ['src/Lib'] });
});
