'use strict';
// Editor resolver, tree messages, readiness, and command-level preview regressions.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { createTreeProvider } = require('../src/views/changes/tree-provider');
const { clearVirtualText } = require('../src/engine/textpos');
const { ts, root, response } = require('./bug-regressions-helpers');
const { createFakeClock } = require('./fake-clock');

test('editor commands refresh the selected PR, preserve preview documents, and restore workspace checkpoints', async () => {
  const Module = require('module');
  const originalLoad = Module._load, originalFetch = global.fetch;
  const { execFileSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-editor-'));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const state = new Map(), commands = new Map(), providers = new Map(), errors = [], diffs = [], updates = [];
  const baseStub = require('./vscode-stub');
  let head = 'h1', quickPick = { id: 'preview' }, tickListener;
  const cfg = { get: (name, fallback) => ({ prewarm: false, analyseOnStartup: false, fetchBase: false })[name] ?? fallback,
    update: async (...args) => updates.push(args) };
  const disposable = () => ({ dispose() {} });
  const stub = { ...baseStub, ConfigurationTarget: { Workspace: 2 }, ProgressLocation: { Window: 10 },
    Position: class { constructor(line, character) { this.line = line; this.character = character; } },
    Range: class { constructor(...args) { this.args = args; } },
    languages: { registerCodeLensProvider: disposable },
    authentication: { getSession: async () => ({ accessToken: 'test' }) },
    window: {
      createOutputChannel: () => ({ appendLine() {}, dispose() {}, show() {} }),
      registerFileDecorationProvider: disposable,
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTreeView: () => ({ dispose() {}, onDidChangeCheckboxState: (fn) => { tickListener = fn; return disposable(); },
        onDidChangeSelection: disposable, onDidChangeVisibility: disposable, reveal: async () => {} }),
      registerWebviewViewProvider: disposable, onDidChangeTextEditorSelection: disposable, onDidChangeActiveTextEditor: disposable, onDidChangeVisibleTextEditors: disposable,
      withProgress: async (_, fn) => fn({ report() {} }),
      showQuickPick: async () => quickPick,
      showWarningMessage: async () => undefined,
      showErrorMessage: (e) => errors.push(e), showInformationMessage() {}, setStatusBarMessage() {},
      visibleTextEditors: [],
    },
    commands: {
      registerCommand: (name, fn) => { commands.set(name, fn); return disposable(); },
      executeCommand: async (name, ...args) => {
        if (name === 'vscode.prepareCallHierarchy') return [{}];
        if (name === 'vscode.provideIncomingCalls' || name === 'vscode.executeReferenceProvider') return [];
        if (name === 'vscode.diff') diffs.push(args);
        return commands.get(name)?.(...args);
      },
    },
    comments: require('./extension-env').createCommentsApi().api,
    workspace: { workspaceFolders: [{ uri: baseStub.Uri.file(dir) }], getConfiguration: () => cfg, onDidChangeWorkspaceFolders: () => ({ dispose() {} }), onDidChangeConfiguration: () => ({ dispose() {} }),
      registerTextDocumentContentProvider: (scheme, p) => { providers.set(scheme, p); return disposable(); },
      textDocuments: [], onDidOpenTextDocument: disposable, onDidCloseTextDocument: disposable,
      createFileSystemWatcher: () => ({ onDidChange: disposable, onDidCreate: disposable, onDidDelete: disposable, dispose() {} }) },
  };
  const context = () => ({ subscriptions: [], workspaceState: { get: (k) => state.get(k), update: async (k,v) => state.set(k,v) } });
  try {
    git('init', '-q', '--initial-branch=main'); git('config','user.name','Test'); git('config','user.email','test@example.com');
    fs.writeFileSync(path.join(dir,'README.md'),'test');
    fs.writeFileSync(path.join(dir,'tsconfig.json'), '{"include":["*.ts"]}');
    const originalSource = 'export function renamed(){\n const x=1;\n const y=x+2;\n return y;\n}\n';
    fs.writeFileSync(path.join(dir,'old.ts'), originalSource);
    git('add','.'); git('commit','-qm','base');
    git('remote','add','origin','https://github.com/example/repo.git');
    global.fetch = async (url) => {
      const u = new URL(url);
      const pr = { number: 7, title: 'test', head: { ref: 'feature', sha: head }, base: { ref: 'main', sha: 'base-tip' }, changed_files: 1 };
      if (u.pathname.endsWith('/pulls')) return response(200, [pr]);
      if (u.pathname.endsWith('/pulls/7')) return response(200, pr);
      if (u.pathname.includes('/compare/')) return response(200, { merge_base_commit: { sha: 'merge' } });
      if (u.pathname.endsWith('/files')) return response(200, [{ filename: 'src/a.ts', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' }]);
      if (u.pathname.endsWith('tsconfig.json')) return response(404, {});
      if (u.pathname.endsWith('/contents/src/a.ts')) {
        const ref = u.searchParams.get('ref');
        return response(200, ref === 'merge' ? 'export function a() {}' : `export function a(x: string) { return '${ref}'; }`, 'text/plain');
      }
      throw new Error('Unexpected request '+url);
    };
    Module._load = function(name, ...args) { return name === 'vscode' ? stub : originalLoad.call(this, name, ...args); };
    for (const name of ['../src/extension','../src/session/resolver-vscode']) delete require.cache[require.resolve(name)];
    const extension = require('../src/extension');
    const first = context(); extension.activate(first);
    await commands.get('impactTree.openPullRequest')({ number: 7, title: 'test', headSha: 'stale' });
    assert.deepEqual(errors, []);
    const finding = { finding: { relPath: 'src/a.ts', file: path.join(dir,'src/a.ts'), startLine: 1 } };
    await commands.get('impactTree.openChange')(finding);
    const oldUri = diffs.at(-1)[1];
    assert.match(await providers.get('impacttree-pr').provideTextDocumentContent(oldUri), /h1/);
    head = 'h2';
    await commands.get('impactTree.refresh')();
    await commands.get('impactTree.openChange')(finding);
    const newUri = diffs.at(-1)[1];
    assert.notEqual(newUri.query, oldUri.query);
    assert.match(await providers.get('impacttree-pr').provideTextDocumentContent(newUri), /h2/);
    // The first preview is no longer held; its tab is rebuilt from GitHub at its own commit.
    assert.match(await providers.get('impacttree-pr').provideTextDocumentContent(oldUri), /h1/);
    await commands.get('impactTree.computeTestReach')();
    await commands.get('impactTree.openChange')(finding);
    assert.equal(diffs.at(-1)[1].scheme, 'impacttree-pr');
    await commands.get('impactTree.setCheckpoint')();
    assert.equal(state.get('impactTree.checkpoint'), git('rev-parse','HEAD'));
    first.subscriptions.forEach((s) => s.dispose()); extension.deactivate();
    git('mv','old.ts','new.ts');
    fs.writeFileSync(path.join(dir,'new.ts'), originalSource.replace('x=1','x=2'));
    git('add','-A');
    const second = context(); extension.activate(second);
    quickPick = { id: 'checkpoint', label: 'Since checkpoint' };
    await commands.get('impactTree.selectMode')();
    assert.deepEqual(errors, []);
    assert.deepEqual(updates.at(-1), ['mode','checkpoint',2]);
    await commands.get('impactTree.openChange')({ finding: { relPath: 'new.ts', file: path.join(dir,'new.ts'), startLine: 1 } });
    assert.equal(await providers.get('impacttree-base').provideTextDocumentContent(diffs.at(-1)[0]), originalSource);
    await commands.get('impactTree.openFile')({relPath:'new.ts',status:'renamed'});
    assert.equal(await providers.get('impacttree-base').provideTextDocumentContent(diffs.at(-1)[0]), originalSource);
    // an "Top-level changes" row opens its file's diff at the first changed line
    await commands.get('impactTree.openFile')({ type: 'outside', relPath: 'new.ts', status: 'renamed', ranges: [[6.5, 6.5], [9, 12]] });
    assert.deepEqual(diffs.at(-1)[3].selection.args, [6, 0, 6, 0]);
    await commands.get('impactTree.openFile')({ type: 'outside', relPath: 'new.ts', status: 'renamed', ranges: [[2, 4]] });
    assert.deepEqual(diffs.at(-1)[3].selection.args, [1, 0, 1, 0]);
    await commands.get('impactTree.openCaller')({file:path.join(dir,'new.ts'),pos:16});
    assert.equal(await providers.get('impacttree-base').provideTextDocumentContent(diffs.at(-1)[0]), originalSource);
    assert.equal(typeof tickListener, 'function');
    second.subscriptions.forEach((s) => s.dispose()); extension.deactivate();
  } finally {
    Module._load = originalLoad; global.fetch = originalFetch;
    for (const name of ['../src/extension','../src/session/resolver-vscode']) delete require.cache[require.resolve(name)];
    fs.rmSync(dir, { recursive: true, force: true }); clearVirtualText();
  }
});

test('editor resolver resets per-run statistics and classifies tests relative to the repository', async () => {
  const Module = require('module'), originalLoad = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-resolver-'));
  const repo = path.join(dir,'tests','project'); fs.mkdirSync(repo, { recursive: true });
  const file = path.join(repo,'source.ts'); fs.writeFileSync(file,'function caller() { target(); }');
  try {
    const stub = { ...require('./vscode-stub'), Position: class {}, commands: { executeCommand: async (name) => {
      if (name === 'vscode.prepareCallHierarchy') return [{}];
      if (name === 'vscode.provideIncomingCalls') return [{ from: { uri: { fsPath: file }, name: 'caller', selectionRange: { start: { line: 0, character: 9 } } }, fromRanges: [{ start: { line: 0, character: 20 }, end: { line: 0, character: 26 } }] }];
      return [];
    } } };
    Module._load = function(name, ...args) { return name === 'vscode' ? stub : originalLoad.call(this,name,...args); };
    delete require.cache[require.resolve('../src/session/resolver-vscode')];
    const resolver = require('../src/session/resolver-vscode').createVscodeResolver({ repoRoot: repo });
    assert.equal((await resolver.incoming(file,0))[0].test, false);
    assert.equal(resolver.stats().incomingCalls,1);
    resolver.clear();
    assert.equal(resolver.stats().incomingCalls,0); assert.deepEqual(resolver.stats().emptyAt,[]);
    assert.equal(resolver.isWarm(),true);
  } finally { Module._load = originalLoad; delete require.cache[require.resolve('../src/session/resolver-vscode')]; fs.rmSync(dir,{recursive:true,force:true}); }
});

test('editor distinguishes no references, callbacks, failed queries, and unsupported providers', async () => {
  const Module = require('module'), original = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'it-empty-'));
  const file = path.join(dir,'a.ts'); fs.writeFileSync(file,'function target() {}');
  let mode='none';
  const stub = { ...require('./vscode-stub'), Position: class { constructor(line,character){ Object.assign(this,{line,character}); } },
    commands: { executeCommand: async name => {
      if(mode==='failed') throw Error('failed');
      if(name==='vscode.prepareCallHierarchy') return mode==='unsupported'?[]:[{}];
      if(name==='vscode.provideIncomingCalls') return mode==='no-result'?undefined:[];
      if(name==='vscode.executeReferenceProvider') {
        if(mode==='refs-failed') throw Error('failed');
        const declaration={uri:{fsPath:file},range:{start:{line:0,character:9},end:{line:0,character:15}}};
        return mode==='callback'?[declaration,{uri:{fsPath:path.join(dir,'other.ts')},range:declaration.range}]:[declaration];
      }
    } } };
  try {
    Module._load=function(name,...args){return name==='vscode'?stub:original.call(this,name,...args);};
    delete require.cache[require.resolve('../src/session/resolver-vscode')];
    const {createVscodeResolver}=require('../src/session/resolver-vscode');
    for(const [m,expected] of [['none','none'],['callback','unknown'],['failed','unknown'],['refs-failed','unknown'],['unsupported','unknown'],['no-result','unknown']]) {
      // The default cold phase, on a fake clock: a server that never has an item polls for
      // the whole cold deadline, which the test fast-forwards instead of waiting out.
      mode=m; const clock=createFakeClock(); const resolver=createVscodeResolver({repoRoot:dir,retries:0,clock});
      const state=resolver.callerState(file,9);
      await clock.advance(120000);
      assert.equal((await state).state,expected,m);
      assert.equal(clock.pending(),0,`${m}: no timer left behind`);
    }
  } finally { Module._load=original; delete require.cache[require.resolve('../src/session/resolver-vscode')]; fs.rmSync(dir,{recursive:true,force:true}); }
});

test('a production-only caller query is answered from the all-callers one, finished or not', async () => {
  const Module = require('module'), originalLoad = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-resolver-'));
  const file = path.join(dir, 'source.ts'); fs.writeFileSync(file, 'function caller() { target(); }');
  const testFile = path.join(dir, 'source.test.ts'); fs.writeFileSync(testFile, 'function spec() { target(); }');
  const broken = path.join(dir, 'broken.ts'); fs.writeFileSync(broken, 'function other() { target(); }');
  let provided = 0;
  const call = (uri, name) => ({ from: { uri: { fsPath: uri }, name, selectionRange: { start: { line: 0, character: 9 } } }, fromRanges: [{ start: { line: 0, character: 20 }, end: { line: 0, character: 26 } }] });
  try {
    const stub = { ...require('./vscode-stub'), Position: class {}, commands: { executeCommand: async (name, uri) => {
      if (uri && uri.fsPath === broken) throw new Error('server down');
      if (name === 'vscode.prepareCallHierarchy') return [{}];
      if (name === 'vscode.provideIncomingCalls') { provided++; return [call(file, 'caller'), call(testFile, 'spec')]; }
      return [];
    } } };
    Module._load = function (name, ...args) { return name === 'vscode' ? stub : originalLoad.call(this, name, ...args); };
    delete require.cache[require.resolve('../src/session/resolver-vscode')];
    const resolver = require('../src/session/resolver-vscode').createVscodeResolver({ repoRoot: dir, retries: 0 });
    const all = await resolver.incomingWithStatus(file, 0);
    assert.deepEqual(all.callers.map((c) => [c.label, c.test]), [['caller', false], ['spec', true]]);
    // The walk asks without tests: the same answer minus the test caller, and no second round trip.
    const production = await resolver.incomingWithStatus(file, 0, false);
    assert.deepEqual(production, { callers: all.callers.filter((c) => !c.test), complete: true });
    assert.equal(provided, 1, 'the provider answered once for both scopes');
    assert.equal(resolver.stats().cacheHits, 1);
    // A query that did not finish is not asked again either: it ends the same way, at once.
    const failed = await resolver.incomingWithStatus(broken, 0);
    assert.equal(failed.complete, false);
    const calls = resolver.stats().incomingCalls;
    const failedProduction = await resolver.incomingWithStatus(broken, 0, false);
    assert.equal(failedProduction.complete, false);
    assert.equal(failedProduction.reason, failed.reason);
    assert.equal(resolver.stats().incomingCalls, calls, 'the failed query was not repeated');
    // A production-only query of its own is still made and cached under its own scope.
    const fresh = await resolver.incomingWithStatus(testFile, 0, false);
    assert.equal(fresh.complete, true);
    assert.equal(provided, 2);
  } finally { Module._load = originalLoad; delete require.cache[require.resolve('../src/session/resolver-vscode')]; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a finding with no callers found is not shown as updated', () => {
  const provider = createTreeProvider(require('./vscode-stub'), { getState: () => ({ rowDetail: 'hover' }), resolver: {} });
  const finding = (callerState) => ({ type: 'finding', label: 'target', name: 'target', file: '/review/t.ts', pos: 1,
    finding: { label: 'target', relPath: 't.ts', startLine: 1, component: '(root)', kinds: [{ id: 'optional-param', short: '+optional param' }],
      callerState, staleCallers: 0, stale: [], throwsAdded: [], score: 1 } });
  const none = provider.getTreeItem(finding('none'));
  assert.equal(none.description, 'no callers');
  assert.match(none.tooltip.value, /Nothing calls it/);
  assert.doesNotMatch(none.tooltip.value, /Every caller was updated/);
  assert.match(provider.getTreeItem(finding('resolved')).tooltip.value, /Every caller was updated/);
  assert.match(provider.getTreeItem(finding(undefined)).tooltip.value, /callers could not be found/);
});

test('an expansion whose caller query failed or did not finish says so', async () => {
  const expand = (resolver) => createTreeProvider(require('./vscode-stub'), { getState: () => ({ rel: (f) => path.relative(root, f) }), resolver })
    .getChildren({ type: 'caller', file: '/review/t.ts', pos: 1 });
  const caller = { file: '/review/c.ts', pos: 1, label: 'caller' };
  const failed = await expand({ incoming: async () => { throw new Error('tsserver crashed'); } });
  assert.deepEqual(failed.map((r) => [r.type, r.label, r.tooltip]), [['message', 'Callers could not be loaded', 'tsserver crashed']]);
  const notReady = await expand({ incomingWithStatus: async () => ({ callers: [], complete: false, reason: 'language server not ready' }) });
  assert.deepEqual(notReady.map((r) => [r.type, r.label]), [['message', 'Callers could not be loaded']]);
  const partial = await expand({ incomingWithStatus: async () => ({ callers: [caller], complete: false, reason: 'command-bus callers unavailable' }) });
  assert.deepEqual(partial.map((r) => [r.type, r.label]), [['caller', 'caller'], ['message', 'More callers may be missing']]);
  const complete = await expand({ incomingWithStatus: async () => ({ callers: [], complete: true }) });
  assert.deepEqual(complete, []);
  // A resolver that cannot report completion does not get to look complete.
  const silent = await expand({ incoming: async () => [caller] });
  assert.deepEqual(silent.map((r) => [r.type, r.label]), [['caller', 'caller'], ['message', 'More callers may be missing']]);
});

test('editor caller queries report whether they completed, and retry incomplete ones', async () => {
  const Module = require('module'), original = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-status-'));
  const file = path.join(dir, 'a.ts'); fs.writeFileSync(file, 'function target() {}');
  const cqrsId = require.resolve('../src/engine/edges-cqrs');
  const realCqrs = require.cache[cqrsId];
  let mode = 'failed', cqrsFails = false;
  const stub = { ...require('./vscode-stub'), Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: async (name) => {
      if (mode === 'failed') throw Error('server down');
      if (name === 'vscode.prepareCallHierarchy') return [{}];
      if (name === 'vscode.provideIncomingCalls') return [];
      if (name === 'vscode.executeReferenceProvider') return [{ uri: { fsPath: file }, range: { start: { line: 0, character: 9 }, end: { line: 0, character: 15 } } }];
    } } };
  const fakeCqrs = new Module(cqrsId); fakeCqrs.loaded = true;
  fakeCqrs.exports = { makeCqrsEdges: () => ({ isHandlerExecute: () => false,
    extraCallers: async () => { if (cqrsFails) throw new Error('index unavailable'); return { callers: [], unresolved: [] }; } }) };
  try {
    Module._load = function (name, ...args) { return name === 'vscode' ? stub : original.call(this, name, ...args); };
    require.cache[cqrsId] = fakeCqrs;
    delete require.cache[require.resolve('../src/session/resolver-vscode')];
    const { createVscodeResolver } = require('../src/session/resolver-vscode');
    const resolver = createVscodeResolver({ repoRoot: dir, retries: 0, ts, filterInherited: false });
    const first = await resolver.incomingWithStatus(file, 9);
    assert.equal(first.complete, false);
    assert.equal((await resolver.callerState(file, 9)).state, 'unknown');
    mode = 'ok';
    assert.deepEqual(await resolver.incomingWithStatus(file, 9), { callers: [], complete: true }, 'an incomplete answer is not cached');
    const cqrsResolver = createVscodeResolver({ repoRoot: dir, retries: 0, ts, filterInherited: false });
    cqrsFails = true;
    const partial = await cqrsResolver.incomingWithStatus(file, 9);
    assert.equal(partial.complete, false);
    assert.match(partial.reason, /command-bus callers unavailable — index unavailable/);
    assert.equal((await cqrsResolver.callerState(file, 9)).state, 'unknown', 'a failed command-bus lookup is not "no callers"');
    cqrsFails = false;
    assert.equal((await cqrsResolver.callerState(file, 9)).state, 'none');
  } finally {
    Module._load = original;
    if (realCqrs) require.cache[cqrsId] = realCqrs; else delete require.cache[cqrsId];
    delete require.cache[require.resolve('../src/session/resolver-vscode')];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- readiness: a failed warm-up must be retried, not remembered ---------------------
test('ensureReady retries after a failed prepare, shares a running one, and keeps a successful one', async () => {
  const analyzeModule = require('../src/languages/typescript/load');
  const resolverPath = require.resolve('../src/session/resolver-vscode');
  const realLoad = analyzeModule.loadTypeScript, realResolver = require.cache[resolverPath];
  let creations = 0, failNext = true;
  analyzeModule.loadTypeScript = () => ts;
  require.cache[resolverPath] = { id: resolverPath, filename: resolverPath, loaded: true, exports: {
    createVscodeResolver: () => {
      creations++;
      if (failNext) { failNext = false; throw new Error('resolver exploded'); }
      return { isWarm: () => true, warmUp: async () => true };
    },
  } };
  try {
    const { createReadiness } = require('../src/session/readiness');
    const vscodeStub = { workspace: { getConfiguration: () => ({ get: (_, fallback) => fallback }) } };
    const logs = [];
    const session = { repoRoot: () => os.tmpdir(), phase: 'idle', resolver: null, readyPromise: null };
    const { ensureReady } = createReadiness(vscodeStub, session, { log: (m) => logs.push(m) });

    assert.equal(await ensureReady(), false, 'the failed prepare reports failure');
    assert.equal(session.resolver, null);
    assert.equal(session.phase, 'idle', 'readiness leaves the displayed phase to the session lifecycle');
    assert.ok(logs.some((m) => m.includes('resolver exploded')));

    // the next call prepares afresh; two calls during that prepare share one promise
    const first = ensureReady();
    const second = ensureReady();
    assert.equal(first, second, 'concurrent callers share the running promise');
    assert.equal(await first, true);
    assert.ok(session.resolver, 'the retry created the resolver');
    assert.equal(creations, 2, 'one failed prepare plus exactly one retry');

    // success is cached: a further call neither re-runs nor builds another resolver
    assert.equal(await ensureReady(), true);
    assert.equal(creations, 2);
  } finally {
    analyzeModule.loadTypeScript = realLoad;
    if (realResolver) require.cache[resolverPath] = realResolver; else delete require.cache[resolverPath];
  }
});

// S8: the editor resolver over a fake language whose extras say whether a reason is lasting.
function fakeLanguageResolver({ more, targets = () => [], failAt = new Set() }) {
  const Module = require('module'), originalLoad = Module._load;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'it-lasting-'));
  const file = path.join(dir, 'a.fake'); fs.writeFileSync(file, 'one\ntwo\nthree\nfour');
  const asked = []; // `line` of every prepareCallHierarchy
  const caller = { from: { uri: { fsPath: file }, name: 'caller', selectionRange: { start: { line: 3, character: 0 } } }, fromRanges: [] };
  const stub = { ...require('./vscode-stub'), Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
    commands: { executeCommand: async (name, arg, position) => {
      if (name === 'vscode.prepareCallHierarchy') {
        asked.push(position.line);
        if (failAt.has(position.line)) throw new Error('server down');
        return [{ line: position.line }];
      }
      if (name === 'vscode.provideIncomingCalls') return arg.line === 0 ? [caller] : [];
      return [];
    } } };
  const extras = { droppedStat: 'valueUsesDropped', suppressedReason: '', unseenUsers: async () => null, clear() {},
    callerTargets: (f, pos) => targets(pos).map((p) => ({ file, pos: p })),
    query: () => ({ isSuppressed: () => false, filter: (c) => ({ kept: c, dropped: 0 }), moreCallers: more }) };
  const language = { id: 'fake', editorCallers: () => extras };
  Module._load = function (name, ...args) {
    if (name === 'vscode') return stub;
    if (name === '../languages/index') return { languageFor: () => language };
    return originalLoad.call(this, name, ...args);
  };
  delete require.cache[require.resolve('../src/session/resolver-vscode')];
  const resolver = require('../src/session/resolver-vscode').createVscodeResolver({ repoRoot: dir, retries: 0 });
  Module._load = originalLoad;
  delete require.cache[require.resolve('../src/session/resolver-vscode')];
  return { resolver, file, asked, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('S8: an incomplete answer is kept for the analysis only when its reason is lasting', async () => {
  const lasting = fakeLanguageResolver({ more: async () => ({ callers: [], incompleteReason: 'through an interface', lasting: true }) });
  try {
    const { resolver, file, asked } = lasting;
    const first = await resolver.incomingWithStatus(file, 0);
    assert.deepEqual([first.complete, first.reason, first.callers.length], [false, 'through an interface', 1]);
    assert.deepEqual(await resolver.incomingWithStatus(file, 0), first, 'served from the cache');
    // The production-only query is the all-callers answer, incomplete as it is.
    const production = await resolver.incomingWithStatus(file, 0, false);
    assert.deepEqual([production.complete, production.reason], [false, 'through an interface']);
    assert.equal(asked.length, 1, 'asked once for all three');
    assert.equal(resolver.stats().cacheHits, 2);
    resolver.clear();
    await resolver.incomingWithStatus(file, 0);
    assert.equal(asked.length, 2, 'clear() starts over');
  } finally { lasting.done(); }
  // Not lasting (a failed search): asked again, as before S8; a caller retry run asks it again too.
  // Within the analysis the server's ready hierarchy is reused and the failed search is run
  // again; a retry run asks the server again as well.
  let searches = 0;
  const failing = fakeLanguageResolver({ more: async () => { searches++; return { callers: [], incompleteReason: 'search failed' }; } });
  try {
    const { resolver, file, asked } = failing;
    await resolver.incomingWithStatus(file, 0);
    await resolver.incomingWithStatus(file, 0);
    assert.deepEqual([asked.length, searches], [1, 2]);
    resolver.beginRetry();
    const production = await resolver.incomingWithStatus(file, 0, false);
    assert.equal(production.reason, 'search failed');
    assert.deepEqual([asked.length, searches], [2, 3]);
  } finally { failing.done(); }
});

test('S8: caller-target answers are memoised per analysis, shared in flight, failures not kept', async () => {
  // Positions 0 and 4 (lines 0 and 1) both have the caller target at line 2 (offset 8); line 3 (offset 14) fails.
  const t = fakeLanguageResolver({ more: null, targets: (pos) => (pos === 14 ? [] : [8, 14]), failAt: new Set([3]) });
  try {
    const { resolver, file, asked } = t;
    const [a, b] = await Promise.all([resolver.incomingWithStatus(file, 0), resolver.incomingWithStatus(file, 4)]);
    assert.equal(a.complete, false, 'a failed target keeps the answer incomplete');
    assert.equal(b.complete, false);
    const at = (line) => asked.filter((l) => l === line).length;
    assert.equal(at(2), 1, 'the shared target was asked once');
    assert.ok(resolver.stats().targetAnswersShared >= 1);
    const failedBefore = at(3);
    await resolver.incomingWithStatus(file, 0);
    assert.equal(at(3), failedBefore + 1, 'a failed target is asked again');
    assert.equal(at(2), 1, 'an answered one is not');
    resolver.beginRetry();
    await resolver.incomingWithStatus(file, 0);
    assert.equal(at(2), 2, 'a caller retry run asks its targets again');
    resolver.clear();
    await resolver.incomingWithStatus(file, 4);
    assert.equal(at(2), 3, 'clear() drops the memo');
  } finally { t.done(); }
});
