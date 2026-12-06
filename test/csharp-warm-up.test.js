'use strict';
// C#'s editor warm-up and waiting notice (Part C, C6): the warm-up target is the first method
// or constructor of the first changed C# file, read from the outline of its text on disk
// (C-D3: symbols never come from Roslyn), skipped with one log line when the editor offers no
// services or the probe said no; the probe's wait inside `prepare` is reported as a
// `server-wait` progress phase, which the session shows as a ticking message until it ends.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { withEnv, localResult, finding, CSHARP_SOURCE } = require('./extension-env');
const { createFakeClock } = require('./fake-clock');
const vscodeStub = require('./vscode-stub');
const { createVscodeServices } = require('../src/session/services-vscode');
const { createCsharpProvider, NO_HIERARCHY_NOTE } = require('../src/languages/csharp/provider');

const flush = () => new Promise(setImmediate);
// Waits until `cond` holds, for at most 10 s of real time. The session behind these views runs
// real git, so a fixed number of event-loop turns runs out on a busy machine (a CI runner with
// four files at once) before its output arrives.
const until = async (cond, what) => {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise((resolve) => { setTimeout(resolve, 10); });
  assert.ok(cond(), what);
};
const WARM_AT = CSHARP_SOURCE.indexOf('Warm(');
const LABEL = 'the C# language server (Roslyn)';
const csharpChange = (env) => (o) => localResult(o, { findings: [finding('Warm', path.join(env.dir, 'T.cs'), WARM_AT)] });
const windowProgress = (env) => env.seen.progress.filter((p) => p.options.location === env.vscode.ProgressLocation.Window);

test('a C#-only review warms Roslyn at the first method, inside its class, from the outline', () => withEnv(async (env) => {
  env.hooks.warm = false;
  env.hooks.localPrepared = csharpChange(env);
  env.hooks.serverSymbols = () => assert.fail('symbols never come from Roslyn');
  const warm = env.holds.warmUp.next();
  const running = env.refresh();
  await warm.reached;
  assert.deepEqual(env.seen.warmUpAt.map((w) => [path.basename(w.file), w.pos]), [['T.cs', WARM_AT]], 'the method, not the field before it');
  assert.deepEqual(env.seen.servicesAsked, [], 'Roslyn is asked for nothing');
  warm.release();
  await running;
}, { changedSource: 'csharp' }));

test('the C# warm-up target, without an editor: first method or constructor of the first file only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csharp-warm-'));
  try {
    const files = {
      'Fields.cs': 'class K { int x; public int M() { return 1; } }',
      'Ctor.cs': 'class K { int x; public K() { } public int M() { return 1; } }',
      'Nested.cs': 'class A { class B { void Deep() { } } void Late() { } }',
      'Space.cs': 'namespace N { class K { int x; void M() { void Local() { } } } }',
      'None.cs': 'class K { int x; string P { get; set; } }',
      'Broken.cs': 'class K { void M( }',
    };
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const services = { available: async () => assert.fail('not asked'), documentSymbols: async () => assert.fail('not asked') };
    const log = () => {};
    const provider = createCsharpProvider({ load: async () => ({ ok: true }) });
    const target = (list) => provider.warmUpTarget({ repo: dir, files: list, services, log });
    const at = (name, needle) => ({ file: path.join(dir, name), pos: files[name].indexOf(needle) });
    assert.deepEqual(await target(['Fields.cs']), at('Fields.cs', 'M()'), 'the method, not the field');
    assert.deepEqual(await target(['Ctor.cs']), at('Ctor.cs', 'K() {'), 'a constructor counts');
    assert.deepEqual(await target(['Nested.cs']), at('Nested.cs', 'Deep'), 'through a nested type');
    assert.deepEqual(await target(['Space.cs']), at('Space.cs', 'M()'), 'through a namespace, not the local function');
    assert.equal(await target(['None.cs']), null, 'properties and fields only: none');
    assert.equal(await target(['Broken.cs']), null, 'an unreadable file: none');
    assert.equal(await target(['Missing.cs']), null, 'a file not on disk: none');
    const first = await target(['None.cs', 'Fields.cs']);
    assert.equal(first, null, 'only the first changed C# file is looked at');
    assert.equal(provider.serverLabel, LABEL);
    // Skipped, with one log line each.
    const logged = [];
    assert.equal(await provider.warmUpTarget({ repo: dir, files: ['Fields.cs'], services: null, log: (m) => logged.push(m) }), null);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /^warm-up: C# skipped — /);
    // After a no from the probe: skipped, naming its reason; a later yes warms again.
    let answer = { ok: false, reason: 'the C# extension (ms-dotnettools.csharp) is not installed' };
    const probed = createCsharpProvider({ load: async () => answer });
    const hooks = { services: {}, makeResolver: () => ({}) };
    const ctx = { repo: '/nowhere', files: [], baseTexts: new Map(), headTexts: new Map(), changedRanges: {}, deletions: {}, warnings: [], unanalysable: new Map(), notAnalysedFiles: new Map(), report: () => {}, hooks, unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [] };
    await probed.prepare(ctx);
    assert.ok(ctx.warnings.some((w) => w.startsWith(NO_HIERARCHY_NOTE)));
    const loggedNo = [];
    assert.equal(await probed.warmUpTarget({ repo: dir, files: ['Fields.cs'], services, log: (m) => loggedNo.push(m) }), null);
    assert.deepEqual(loggedNo, ['warm-up: C# skipped — the C# extension (ms-dotnettools.csharp) is not installed']);
    answer = { ok: true };
    await probed.prepare({ ...ctx, warnings: [] });
    assert.deepEqual(await probed.warmUpTarget({ repo: dir, files: ['Fields.cs'], services, log }), at('Fields.cs', 'M()'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the provider's server-wait events -------------------------------------------------------

const BASE = 'namespace N;\npublic class A\n{\n    public int Run(int a) { return 1; }\n}\n';
const HEAD = 'namespace N;\npublic class A\n{\n    public int Run(int a, string b) { return 2; }\n}\n';
const makeCtx = (events, signal) => ({
  repo: '/nowhere', files: [{ path: 'src/A.cs', status: 'modified' }],
  baseTexts: new Map([['src/A.cs', BASE]]), headTexts: new Map([['src/A.cs', HEAD]]),
  changedRanges: { 'src/A.cs': [[4, 4]] }, deletions: {},
  warnings: [], unanalysable: new Map(), notAnalysedFiles: new Map(), report: (e) => { if (e.phase === 'server-wait') events.push(e); },
  hooks: { services: {}, makeResolver: () => ({ kind: 'editor' }) },
  unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [{ path: 'src/A.cs', text: HEAD }],
  ...(signal ? { signal } : {}),
});
const START = { phase: 'server-wait', label: LABEL, note: '(callers from the syntax index after 1 s)' };
const END = { phase: 'server-wait', done: true };

test('the probe\'s wait is reported: start before it, end after it, whether yes, no, timeout or abort', async () => {
  const { isAnalysisCancelled } = require('../src/engine/cancellation');
  const clock = createFakeClock();
  /** @type {Array<(a: any) => void>} */
  const resolvers = [];
  let changes = 0;
  const provider = createCsharpProvider({ load: () => new Promise((resolve) => { resolvers.push(resolve); }), serverChanges: () => changes, deadlineMs: 1000, clock });
  // Yes.
  let events = [];
  let pending = provider.prepare(makeCtx(events));
  await flush();
  assert.deepEqual(events, [START], 'reported before the wait');
  resolvers[0]({ ok: true });
  await pending;
  assert.deepEqual(events, [START, END]);
  // A settled yes reused: no events (the load is not waited on).
  events = [];
  await provider.prepare(makeCtx(events));
  assert.deepEqual(events, [], 'a ready yes is reused silently');
  // A state change: a new load; a no ends the notice.
  changes++;
  events = [];
  pending = provider.prepare(makeCtx(events));
  await flush();
  assert.deepEqual(events, [START]);
  resolvers[1]({ ok: false, reason: 'the C# extension is not active' });
  await pending;
  assert.deepEqual(events, [START, END]);
  // The no is asked again: a timeout ends it too, and the next analysis (past the deadline) falls back at once, silently.
  events = [];
  pending = provider.prepare(makeCtx(events));
  await flush();
  await clock.advance(1000);
  await pending;
  assert.deepEqual(events, [START, END]);
  events = [];
  const warnings = [];
  await provider.prepare({ ...makeCtx(events), warnings });
  assert.deepEqual(events, [], 'past its deadline: at once, no notice');
  assert.ok(warnings.some((w) => w.includes('still loading')), warnings.join('\n'));
  // Abort: a new state change starts a fresh load; aborting ends the notice.
  changes++;
  events = [];
  const c = new AbortController();
  pending = provider.prepare(makeCtx(events, c.signal));
  await flush();
  assert.deepEqual(events, [START]);
  c.abort();
  await assert.rejects(pending, (e) => isAnalysisCancelled(e));
  assert.deepEqual(events, [START, END]);
  // A load that settled while no analysis waited, as a yes: reused, no events.
  changes++;
  const early = new AbortController();
  events = [];
  pending = provider.prepare(makeCtx(events, early.signal));
  await flush();
  early.abort();
  await assert.rejects(pending);
  resolvers[resolvers.length - 1]({ ok: true });
  await flush();
  events = [];
  await provider.prepare(makeCtx(events));
  assert.deepEqual(events, [], 'a yes settled between analyses is reused silently');
});

test('after an aborted wait, the next analysis\'s notice names the time left of the deadline, not the whole of it (C6 review)', async () => {
  const clock = createFakeClock();
  const provider = createCsharpProvider({ load: () => new Promise(() => {}), serverChanges: () => 0, deadlineMs: 10000, clock });
  let events = [];
  const c = new AbortController();
  const first = provider.prepare(makeCtx(events, c.signal));
  await flush();
  assert.equal(events[0].note, '(callers from the syntax index after 10 s)');
  await clock.advance(6000);
  c.abort();
  await assert.rejects(first);
  events = [];
  const second = provider.prepare(makeCtx(events));
  await flush();
  assert.equal(events[0].note, '(callers from the syntax index after 4 s)');
  await clock.advance(4000);
  await second;
});

// ---- the session's notice ------------------------------------------------------------------

test('the session shows the wait as a ticking message in the status bar and the Changes view, and clears it when the wait ends', async () => {
  const clock = createFakeClock();
  await withEnv(async (env) => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    env.hooks.localProgress = async (onProgress) => {
      onProgress({ phase: 'server-wait', label: LABEL, note: '(callers from the syntax index after 90 s)' });
      await gate;
      onProgress({ phase: 'server-wait', done: true });
    };
    env.hooks.localPrepared = csharpChange(env);
    const running = env.refresh();
    await until(() => /Waiting for/.test(env.view().message ?? ''), 'the wait is shown');
    const text = (s) => `Waiting for ${LABEL} to load the projects… ${s} s (callers from the syntax index after 90 s)`;
    assert.match(env.view().message, new RegExp(`(^| · )${text(0).replace(/[().]/g, '\\$&')}$`));
    await clock.advance(12000);
    assert.ok(env.view().message.endsWith(text(12)), env.view().message);
    assert.equal(windowProgress(env)[0].messages.at(-1), text(12));
    release();
    await running;
    assert.ok(!/Waiting for/.test(env.view().message ?? ''), 'the message is cleared');
    assert.ok(windowProgress(env)[0].settled, 'the status-bar progress ended');
    await clock.advance(5000);
    assert.equal(windowProgress(env)[0].messages.at(-1), text(12), 'the timer stopped');
  }, { changedSource: 'csharp', clock });
});

test('a run replaced mid-wait leaves the newer run\'s notice in place, which goes when that run ends (C6 review)', async () => {
  const clock = createFakeClock();
  await withEnv(async (env) => {
    /** @type {Array<() => void>} */
    const gates = [];
    let n = 0;
    env.hooks.localProgress = async (onProgress) => {
      const which = ++n;
      onProgress({ phase: 'server-wait', label: LABEL, note: `(run ${which})` });
      await new Promise((resolve) => { gates.push(() => resolve(undefined)); });
      onProgress({ phase: 'server-wait', done: true });
    };
    env.hooks.localPrepared = csharpChange(env);
    const shows = (s) => (env.view().message ?? '').includes(s);
    const first = env.refresh();
    await until(() => shows('(run 1)'), `run 1's notice: ${env.view().message}`);
    const second = env.refresh();
    await until(() => shows('(run 2)'), `run 2's notice: ${env.view().message}`);
    gates[0]();
    await first.catch(() => {});
    await flush();
    assert.ok(shows('(run 2)'), `the older run's end leaves the newer run's text: ${env.view().message}`);
    assert.ok(!shows('(run 1)'));
    gates[1]();
    await second;
    assert.ok(!/Waiting for/.test(env.view().message ?? ''), env.view().message);
  }, { changedSource: 'csharp', clock });
});

test('a wait that never reports its end is cleared when the analysis ends', async () => {
  await withEnv(async (env) => {
    env.hooks.localProgress = async (onProgress) => { onProgress({ phase: 'server-wait', label: LABEL }); };
    env.hooks.localPrepared = csharpChange(env);
    await env.refresh();
    assert.ok(!/Waiting for/.test(env.view().message ?? ''), env.view().message);
    assert.ok(windowProgress(env)[0].settled);
  }, { changedSource: 'csharp' });
});

test('F2: a warm-up answered during the project load is undone when the load ends; the next caller queries run cold', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csharp-warm-load-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'T.cs');
  fs.writeFileSync(file, CSHARP_SOURCE);
  const clock = createFakeClock();
  let hang = false;
  const vscode = {
    Uri: vscodeStub.Uri,
    Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: async (name) => {
      if (hang) return new Promise(() => {});
      return name === 'vscode.prepareCallHierarchy' ? [{}] : [];
    } },
  };
  const services = createVscodeServices({ vscode, repoRoot: dir, clock });
  const doc = { file, side: 'head' };
  let endLoad;
  const load = () => new Promise((resolve) => { endLoad = resolve; });
  const provider = createCsharpProvider({ load, clock });
  const ctx = { repo: dir, files: [], baseTexts: new Map(), headTexts: new Map(), changedRanges: {}, deletions: {}, warnings: [], unanalysable: new Map(), notAnalysedFiles: new Map(), report: () => {}, hooks: { services, makeResolver: () => ({}) }, unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [] };

  const preparing = provider.prepare(ctx);
  await flush();
  assert.equal(await services.warmUp(doc, WARM_AT), true, 'Roslyn answers while it is still loading');
  assert.equal(services.isWarm(file), true, 'warm during the load');
  endLoad({ ok: true });
  await preparing;
  assert.equal(services.isWarm(file), false, 'the load ended: that answer proved nothing about the loaded projects');

  hang = true;
  const order = [];
  const settled = [];
  const one = services.callerQuery(async (scope) => { order.push('one'); return scope.prepareCallHierarchy(doc, WARM_AT); }, file).catch((e) => { settled.push(['one', clock.now(), e.message]); });
  const two = services.callerQuery(async () => { order.push('two'); }, file).then(() => settled.push(['two', clock.now()]));
  await flush();
  assert.deepEqual(order, ['one'], 'cold: one query asks the loading server, the other waits');
  await clock.advance(5000);
  assert.deepEqual(settled, [], 'not the 5 s deadline');
  await clock.advance(55000);
  assert.deepEqual(settled, [], 'no 60 s deadline per query');
  await clock.advance(60000);
  await Promise.all([one, two]);
  const at = Object.fromEntries(settled.map(([name, ms]) => [name, ms]));
  assert.deepEqual(at, { one: 120000, two: 120000 }, 'the load wait gives up 120 s after the first cold query');
  assert.deepEqual(order, ['one', 'two'], 'past the give-up the waiting query runs');
});

test('F2 (review S2): a warm-up whose caller query was sent during the load and answers after the load ended does not make the server warm', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csharp-warm-held-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'T.cs');
  fs.writeFileSync(file, CSHARP_SOURCE);
  const clock = createFakeClock();
  /** @type {Array<(v: unknown) => void>} */
  const held = [];
  let holdCalls = true;
  const vscode = {
    Uri: vscodeStub.Uri,
    Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: async (name) => {
      if (name === 'vscode.prepareCallHierarchy') return [{}];
      if (name === 'vscode.provideIncomingCalls' && holdCalls) return new Promise((resolve) => held.push(resolve));
      return [];
    } },
  };
  const services = createVscodeServices({ vscode, repoRoot: dir, clock });
  const doc = { file, side: 'head' };
  let endLoad;
  const provider = createCsharpProvider({ load: () => new Promise((resolve) => { endLoad = resolve; }), clock });
  const ctx = { repo: dir, files: [], baseTexts: new Map(), headTexts: new Map(), changedRanges: {}, deletions: {}, warnings: [], unanalysable: new Map(), notAnalysedFiles: new Map(), report: () => {}, hooks: { services, makeResolver: () => ({}) }, unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [] };

  const preparing = provider.prepare(ctx);
  await flush();
  const warming = services.warmUp(doc, WARM_AT, { timeoutMs: 15000 });
  for (let i = 0; i < 50 && !held.length; i++) await flush();
  assert.equal(held.length, 1, 'the warm-up\'s caller query is in flight');
  // An ordinary caller query in flight across the load's end, too.
  const query = services.callerQuery((scope) => scope.incomingCalls({}), file);
  for (let i = 0; i < 50 && held.length < 2; i++) await flush();
  endLoad({ ok: true });
  await preparing;
  assert.equal(services.isWarm(file), false);
  holdCalls = false;
  for (const release of held) release([]);
  await query;
  for (let i = 0; i < 20; i++) await flush();
  assert.equal(services.isWarm(file), false, 'answers sent before the load ended prove nothing');
  // The warm-up asks again within its budget, after the load: that answer counts.
  let warmed = null;
  warming.then((v) => { warmed = v; });
  for (let i = 0; i < 40 && warmed === null; i++) { await clock.advance(500); await flush(); }
  assert.equal(warmed, true);
  assert.equal(services.isWarm(file), true);
});

test('F2 (review S3): a reload that ends with the tracker\'s "loaded" after an analysis trusted the probe resets the warm flags', async (t) => {
  const { createServerStateTracker, SERVER_STATE_LOADED } = require('../src/languages/csharp/provider');
  // The tracker tells its listeners on each move into "loaded", not on other states or a repeat.
  const tracker = createServerStateTracker();
  let told = 0;
  tracker.onLoaded(() => { told++; });
  tracker.note(SERVER_STATE_LOADED);
  tracker.note(SERVER_STATE_LOADED);
  tracker.note(2);
  assert.equal(told, 1);
  tracker.note(SERVER_STATE_LOADED);
  assert.equal(told, 2);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csharp-warm-reload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'T.cs');
  fs.writeFileSync(file, CSHARP_SOURCE);
  const clock = createFakeClock();
  const vscode = {
    Uri: vscodeStub.Uri,
    Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: async (name) => (name === 'vscode.prepareCallHierarchy' ? [{}] : []) },
  };
  const services = createVscodeServices({ vscode, repoRoot: dir, clock });
  const editorTracker = createServerStateTracker();
  const provider = createCsharpProvider({ load: async () => ({ ok: true }), serverChanges: () => editorTracker.changes, onServerLoaded: (fn) => editorTracker.onLoaded(fn), clock });
  const ctx = { repo: dir, files: [], baseTexts: new Map(), headTexts: new Map(), changedRanges: {}, deletions: {}, warnings: [], unanalysable: new Map(), notAnalysedFiles: new Map(), report: () => {}, hooks: { services, makeResolver: () => ({}) }, unit: { component: 'pull request', projectRoot: '' }, syntacticSources: [] };
  await provider.prepare(ctx);
  // A checkout: the session resets the services; the next analysis starts before the
  // tracker counted the reload, so the probe is still trusted and no wait starts.
  services.expectReload();
  await provider.prepare({ ...ctx, warnings: [] });
  assert.equal(await services.warmUp({ file, side: 'head' }, WARM_AT), true, 'warmed while Roslyn reloads');
  editorTracker.note(2);
  assert.equal(services.isWarm(file), true, 'a non-loaded state does not reset');
  editorTracker.note(SERVER_STATE_LOADED);
  assert.equal(services.isWarm(file), false, 'the reload ended: the next caller queries run cold');
});

test('review N1: an item or reference list asked before a reload and answered after it does not mark the server warm', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csharp-warm-n1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'T.cs');
  fs.writeFileSync(file, CSHARP_SOURCE);
  /** @type {Array<(v: unknown) => void>} */
  const held = [];
  const vscode = {
    Uri: vscodeStub.Uri,
    Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: (name) => {
      if (name === 'vscode.prepareCallHierarchy' || name === 'vscode.executeReferenceProvider') return new Promise((resolve) => held.push(resolve));
      return Promise.resolve([]);
    } },
  };
  const services = createVscodeServices({ vscode, repoRoot: dir, clock: createFakeClock() });
  const doc = { file, side: 'head' };
  const items = services.prepareCallHierarchy(doc, WARM_AT);
  const refs = services.references(doc, WARM_AT);
  for (let i = 0; i < 50 && held.length < 2; i++) await flush();
  assert.equal(held.length, 2);
  services.expectReload();
  held[0]([{ name: 'Warm', uri: vscodeStub.Uri.file(file), range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, selectionRange: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }]);
  held[1]([{ uri: vscodeStub.Uri.file(file), range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }]);
  await Promise.allSettled([items, refs]);
  assert.equal(services.isServerWarm(), false, 'answers to requests sent before the reload prove nothing about the reloaded server');
});
