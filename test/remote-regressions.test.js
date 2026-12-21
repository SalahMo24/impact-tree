'use strict';
// GitHub pagination, remote analysis, and PR-preview pipeline regressions.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { analyzeRemote } = require('../src/engine/analyze-remote');
const { clearVirtualText } = require('../src/engine/textpos');
const { ts, root, response, client, CONCURRENCY_CASES, assertConcurrencyWarnings } = require('./bug-regressions-helpers');

test('GitHub pagination, exact caps, rate limits, and unsupported file encoding', async () => {
  const original = global.fetch;
  try {
    const gh = await client();
    global.fetch = async (url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      const total = url.includes('/files?') ? 450 : 123;
      return response(200, Array.from({ length: Math.max(0, Math.min(100, total - (page - 1) * 100)) }, (_, i) => ({ number: (page - 1) * 100 + i, title: 't', head: { ref: 'f', sha: 'h' }, base: { ref: 'main', sha: 'b' }, filename: `f${i}.ts`, status: 'modified' })));
    };
    assert.equal((await gh.listOpenPullRequests({ owner: 'o', repo: 'r' })).pullRequests.length, 123);
    const files = await gh.listPullRequestFiles({ owner: 'o', repo: 'r' }, 1);
    assert.equal(files.files.length, 300); assert.equal(files.truncated, true);
    global.fetch = async (url) => response(200, Number(new URL(url).searchParams.get('page')) <= 3 ? Array.from({ length: 100 }, () => ({ filename: 'a.ts', status: 'modified' })) : []);
    assert.equal((await gh.listPullRequestFiles({ owner: 'o', repo: 'r' }, 1)).truncated, false);
    global.fetch = async () => response(403, {});
    await assert.rejects(gh.listOpenPullRequests({ owner: 'o', repo: 'r' }), /403/);
    assert.equal(gh.isSignedIn(), true);
    global.fetch = async () => response(200, { encoding: 'none', content: '', size: 2000000 });
    await assert.rejects(gh.fileAtRef({ owner: 'o', repo: 'r' }, 'large.ts', 'head'), /JSON/);
    global.fetch = async () => response(200, { encoding: 'base64', content: Buffer.from('source').toString('base64') });
    assert.equal(await gh.fileAtRef({ owner: 'o', repo: 'r' }, 'a.ts', 'head'), 'source');
    global.fetch = async () => response(401, {});
    await assert.rejects(gh.listOpenPullRequests({ owner: 'o', repo: 'r' }));
    assert.equal(gh.isSignedIn(), false);
  } finally { global.fetch = original; }
});

test('PR analysis uses fresh head and merge base, including remote config inheritance', async () => {
  clearVirtualText();
  const calls = [];
  const pr = { number: 2, headSha: 'fresh', baseSha: 'tip', baseRef: 'main' };
  const texts = {
    'lib/target.ts@merge': 'export function target() { return 0; }\n',
    'lib/target.ts@fresh': 'export function target(required: string) { return 1; }\n',
    'lib/use.ts@fresh': "import { target } from '@lib/target.js'; export function caller() { target(); }\n",
    'lib/use.ts@merge': "import { target } from '@lib/target.js'; export function caller() { target(); }\n",
    'tsconfig.json@fresh': '{"extends":"./tsconfig.base.json"}',
    'tsconfig.base.json@fresh': '{"compilerOptions":{"baseUrl":".","paths":{"@lib/*":["lib/*"]}}}',
  };
  const gh = {
    getPullRequest: async () => pr,
    mergeBase: async (_, base, head) => { assert.equal(base, 'tip'); assert.equal(head, 'fresh'); return 'merge'; },
    listPullRequestFiles: async () => ({ total: 2, files: ['lib/target.ts','lib/use.ts'].map((p) => ({ path: p, oldPath: p, status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' })) }),
    fileAtRef: async (_, p, ref) => { calls.push(`${p}@${ref}`); return texts[`${p}@${ref}`] ?? null; },
  };
  const result = await analyzeRemote({ ts, gh, slug: {}, pr: { ...pr, headSha: 'stale' }, repoRoot: root });
  assert.equal(result.headSha, 'fresh'); assert.equal(result.base.sha, 'merge');
  assert.equal(calls.some((c) => c.endsWith('@tip') || c.endsWith('@stale')), false);
  assert.deepEqual(result.deleted, []);
  assert.deepEqual(result.allChanged.find((c) => c.label === 'target').callers.map((c) => c.label), ['caller']);
  let reads = 0;
  gh.getPullRequest = async () => ++reads === 1 ? pr : { ...pr, headSha: 'pushed-again' };
  await assert.rejects(analyzeRemote({ ts, gh, slug: {}, pr, repoRoot: root }), /changed while/);
  clearVirtualText();
});

test('a preview asks for the listing and the merge base together, and publishes nothing until the PR is known not to have moved', async () => {
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
  const gate = () => { const g = {}; g.promise = new Promise((resolve) => { g.open = resolve; }); return g; };
  const pr = { number: 2, headSha: 'head', baseSha: 'tip', baseRef: 'main' };
  for (const moved of [false, true]) {
    clearVirtualText();
    const asked = [], base = gate(), listing = gate(), again = gate(), texts = gate();
    let published = 0, prReads = 0;
    const names = Array.from({ length: 6 }, (_, i) => `f${i}.ts`);
    const run = analyzeRemote({ ts, slug: {}, pr, repoRoot: root, concurrency: 1, onPrepared: () => { published++; }, gh: {
      getPullRequest: async () => { if (++prReads === 1) return pr; asked.push('pr again'); await again.promise; return moved ? { ...pr, headSha: 'pushed' } : pr; },
      mergeBase: async () => { asked.push('base'); await base.promise; return 'merge'; },
      listPullRequestFiles: async () => { asked.push('listing'); await listing.promise; return { total: 6, files: names.map((p) => ({ path: p, oldPath: p, status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' })) }; },
      fileAtRef: async (_s, p, ref) => { asked.push(p); await texts.promise; return p.startsWith('f') ? `export function a() { return '${ref}'; }\n` : null; },
    } });
    run.catch(() => {});
    await settle();
    assert.deepEqual([...asked].sort(), ['base', 'listing'], 'neither waits for the other');
    base.open(); listing.open(); await settle();
    assert.deepEqual([...asked].sort(), ['base', 'f0.ts', 'f0.ts', 'listing', 'pr again'], 'the texts load while the PR is read again');
    if (moved) {
      again.open(); await settle(); texts.open();
      await assert.rejects(run, /changed while/);
      await settle();
      assert.ok(!asked.includes('f1.ts'), 'no further file is asked for once the PR moved');
      assert.equal(published, 0);
    } else {
      texts.open(); await settle();
      assert.ok(asked.includes('f5.ts'));
      assert.equal(published, 0, 'every text is here, but the PR is not confirmed yet');
      again.open(); await run;
      assert.equal(published, 1);
    }
  }
  clearVirtualText();
});

test('a preview stops asking for configuration once GitHub could not be reached, and says how many it skipped', async () => {
  const { remoteOptions, remotePackages, createConnectionFuse } = require('../src/engine/remote-config');
  const { GitHubNetworkError, GitHubHttpError } = require('../src/github/github-request');
  const unreachable = () => new GitHubNetworkError('/repos/o/r/contents/x', Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }));
  // One file four folders deep: the tsconfig chain asks level by level, so without the fuse
  // every level would be asked and fail in turn.
  const files = ['apps/web/src/features/x.ts'];
  {
    const asked = [];
    const warnings = [];
    const gh = { fileAtRef: async (_, rel) => { asked.push(rel); throw unreachable(); } };
    await remoteOptions(ts, gh, { owner: 'o', repo: 'r' }, 'head', '/remote', files, warnings, undefined);
    assert.equal(asked.length, 1, 'one request, then no more');
    assert.equal(warnings.filter((w) => /unavailable — GitHub could not be reached .*ECONNRESET/.test(w)).length, 1, 'the failed file names the cause');
    assert.deepEqual(warnings.filter((w) => /not fetched after GitHub could not be reached/.test(w)),
      [`4 configuration file(s) not fetched after GitHub could not be reached (${unreachable().message})`], 'one line for the rest');
  }
  // The package loader asks up to 8 at once: those are in flight before the first fails,
  // and the fuse spares the rest (13 package.json paths here).
  {
    const asked = [];
    const warnings = [];
    const gh = { fileAtRef: async (_, rel) => { asked.push(rel); throw unreachable(); } };
    await remotePackages(gh, { owner: 'o', repo: 'r' }, 'head', '/remote', [...files, 'packages/a/b/c/d/e/f/g/y.ts'], warnings, undefined);
    assert.equal(asked.length, 8, 'the first batch was already in flight');
    assert.equal(warnings.filter((w) => /package metadata unavailable — GitHub could not be reached/.test(w)).length, 8);
    assert.deepEqual(warnings.filter((w) => /not fetched after GitHub could not be reached/.test(w)),
      [`5 configuration file(s) not fetched after GitHub could not be reached (${unreachable().message})`]);
  }
  // A 404 or another HTTP answer is GitHub answering: every level is still asked.
  {
    const asked = [];
    const gh = { fileAtRef: async (_, rel) => { asked.push(rel); if (rel === 'tsconfig.json') throw new GitHubHttpError('/x', 500); return null; } };
    const warnings = [];
    await remoteOptions(ts, gh, { owner: 'o', repo: 'r' }, 'head', '/remote', files, warnings, undefined);
    assert.equal(asked.length, 5);
    assert.ok(!warnings.some((w) => /not fetched after/.test(w)));
  }
  // One fuse shared by both loaders: what the first learnt, the second does not pay for.
  {
    const asked = [];
    const warnings = [];
    const fuse = createConnectionFuse(warnings);
    const gh = { fileAtRef: async (_, rel) => { asked.push(rel); throw unreachable(); } };
    await remoteOptions(ts, gh, { owner: 'o', repo: 'r' }, 'head', '/remote', files, warnings, undefined, fuse);
    await remotePackages(gh, { owner: 'o', repo: 'r' }, 'head', '/remote', files, warnings, undefined, fuse);
    assert.equal(asked.length, 1);
    assert.equal(warnings.filter((w) => /not fetched after/.test(w)).length, 2, 'each loader notes its own skipped files');
  }
});

test('remote roots retain separate recursive components beside an ordinary root', async () => {
  const text = 'export function a() { b(); }\nexport function b() { a(); }\nexport function c() { d(); }\nexport function d() { c(); }\nexport function solo() {}\n';
  const gh = { listPullRequestFiles: async () => ({ files: [{ path: 'a.ts', status: 'added', patch: '@@ -0,0 +1,5 @@\n'+text.trimEnd().split('\n').map((l) => '+'+l).join('\n') }] }), fileAtRef: async (_, p) => p === 'a.ts' ? text : null };
  const r = await analyzeRemote({ ts, gh, slug: {}, pr: { number: 1, headSha: 'head', mergeBaseSha: 'base' }, repoRoot: root });
  assert.equal(r.allChanged.filter((c) => c.isRoot).length, 3);
  assert.equal(r.allChanged.find((c) => c.label === 'solo').isRoot, true);
  clearVirtualText();
});

test('Windows PR paths preserve updated-call classification', () => {
  require('child_process').execFileSync(process.execPath, [path.join(__dirname,'windows-preview.js')]);
});

test('changed nested helpers and anonymous defaults resolve through the remote pipeline', async () => {
  const text = 'export class K { run() { const helper = () => 1; return helper(); } }\nexport default () => 1;\n';
  const use = "import build from './a'; export function use() { return build(); }\n";
  const gh = {
    listPullRequestFiles: async () => ({ files: ['a.ts','use.ts'].map((p) => ({ path: p, status: 'added', patch: '@@ -0,0 +1,2 @@\n+'+(p==='a.ts'?text:use).trimEnd().split('\n').join('\n+') })) }),
    fileAtRef: async (_,p) => p==='a.ts'?text:p==='use.ts'?use:null,
  };
  const r = await analyzeRemote({ts,gh,slug:{},pr:{number:1,headSha:'head',mergeBaseSha:'base'},repoRoot:root});
  assert.deepEqual(r.allChanged.find((c) => c.simpleName==='helper').callers.map((c) => c.label),['K.run']);
  assert.deepEqual(r.allChanged.find((c) => c.simpleName==='default').callers.map((c) => c.label),['use']);
  clearVirtualText();
});

test('remote workspace metadata is loaded from the pinned head', async () => {
  const metadata=[];
  const files=[{path:'packages/lib/src/api.ts',status:'modified',patch:'@@ -1 +1 @@\n-old\n+new'},
    {path:'apps/web/use.ts',status:'modified',patch:'@@ -1 +1 @@\n-old\n+new'}];
  const r=await analyzeRemote({ts,repoRoot:'/remote',slug:'demo/repo',pr:{number:1,headSha:'head',baseSha:'base',mergeBaseSha:'base'},gh:{
    listPullRequestFiles:async()=>({files}),
    fileAtRef:async(_,file,ref)=>{
      if(file.endsWith('package.json')) { metadata.push([file,ref]); return file==='packages/lib/package.json'?JSON.stringify({name:'@demo/lib',exports:{'./api':'./src/api.ts'}}):null; }
      if(file==='packages/lib/src/api.ts') return ref==='head'?'export function target(x?:string){}':'export function target(){}';
      if(file==='apps/web/use.ts') return "import {target} from '@demo/lib/api'; export function caller(){target();}";
      return null;
    },
  }});
  assert(metadata.some(([file])=>file==='packages/lib/package.json'));
  assert(metadata.every(([,ref])=>ref==='head'));
  assert.deepEqual(r.allChanged.find(c=>c.label==='target').callers.map(c=>c.label),['caller']);
});

test('remote analysis resolves every symbol whatever impactTree.concurrency holds', async () => {
  const pr = { number: 2, headSha: 'head', mergeBaseSha: 'base' };
  const texts = {
    'lib/target.ts@base': 'export function target() { return 0; }\n',
    'lib/target.ts@head': 'export function target(required: string) { return 1; }\n',
    'lib/use.ts@head': "import { target } from './target'; export function caller() { target(); }\n",
    'lib/use.ts@base': "import { target } from './target'; export function caller() { target(); }\n",
  };
  const gh = {
    listPullRequestFiles: async () => ({ total: 2, files: ['lib/target.ts', 'lib/use.ts'].map((p) => ({ path: p, oldPath: p, status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' })) }),
    fileAtRef: async (_, p, ref) => texts[`${p}@${ref}`] ?? null,
  };
  for (const [value, kind] of CONCURRENCY_CASES) {
    clearVirtualText();
    const r = await analyzeRemote({ ts, gh, slug: {}, pr, repoRoot: root, concurrency: value });
    assert.deepEqual(r.allChanged.find((c) => c.label === 'target').callers.map((c) => c.label), ['caller'], String(value));
    assertConcurrencyWarnings(r, kind, value);
  }
  clearVirtualText();
});

// A preview reads the PR's own files only, so the test callers it can show are test files
// the PR itself changed. Tests elsewhere in the repository cannot be known.
const previewWithTests = ({ testFiles, failTestFetch = false }) => {
  const modified = (p) => ({ path: p, oldPath: p, status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new' });
  const texts = {
    'lib/target.ts@base': 'export function target() { return 0; }\n',
    'lib/target.ts@head': 'export function target(required: string) { return 1; }\n',
    'test/target.test.ts@head': "import { target } from '../lib/target'; export function checksTarget() { target('x'); }\n",
  };
  const fetched = [];
  const gh = {
    listPullRequestFiles: async () => ({ total: 1 + testFiles.length, files: ['lib/target.ts', ...testFiles].map(modified) }),
    fileAtRef: async (_, p, ref) => {
      fetched.push(`${p}@${ref}`);
      if (failTestFetch && p.startsWith('test/')) throw new Error('502 bad gateway');
      return texts[`${p}@${ref}`] ?? null;
    },
  };
  return { fetched, run: () => analyzeRemote({ ts, gh, slug: {}, pr: { number: 3, headSha: 'head', mergeBaseSha: 'base' }, repoRoot: root }) };
};

test('a test file changed in the PR shows as a test caller of a changed function', async () => {
  clearVirtualText();
  const { fetched, run } = previewWithTests({ testFiles: ['test/target.test.ts'] });
  const r = await run();
  const target = r.allChanged.find((c) => c.label === 'target');
  assert.deepEqual(target.callers.map((c) => [c.label, c.test]), [['checksTarget', true]]);
  assert.equal(target.testState, 'covered');
  assert.deepEqual(target.tests, ['checksTarget']);
  assert.equal(r.testReachComputed, true);
  assert.deepEqual(target.stale, [], 'a test caller is never a stale production caller');
  assert.equal(r.allChanged.some((c) => c.relPath.startsWith('test/')), false, 'test files stay out of the changed symbols, as locally');
  assert.deepEqual(fetched.filter((f) => /\.test\.ts@/.test(f)), ['test/target.test.ts@head'], 'head only: a test file is read, never diffed');
  clearVirtualText();
});

test('a preview with no test in the PR says test reach is limited, never that there are no tests', async () => {
  clearVirtualText();
  const { run } = previewWithTests({ testFiles: [] });
  const r = await run();
  const target = r.allChanged.find((c) => c.label === 'target');
  assert.equal(target.testState, 'unknown');
  assert.match(target.testReachIncompleteReason, /only the pull request's own files/);
  assert.deepEqual(r.untested, []);
  clearVirtualText();
});

test('a PR test file that cannot be fetched is reported and keeps test reach limited', async () => {
  clearVirtualText();
  const { run } = previewWithTests({ testFiles: ['test/target.test.ts'], failTestFetch: true });
  const r = await run();
  const target = r.allChanged.find((c) => c.label === 'target');
  assert.equal(target.testState, 'unknown');
  assert.match(target.testReachIncompleteReason, /1 test file\(s\) in the PR could not be fetched/);
  assert.ok(r.warnings.some((w) => /test\/target\.test\.ts.*502/.test(w)), r.warnings.join(' | '));
  clearVirtualText();
});
