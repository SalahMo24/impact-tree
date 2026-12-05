// @ts-check
'use strict';
// Development tests of the MCP server (src/mcp/server.js, tools in src/mcp/tools.js) over a fake
// analysis, for what the golden suite (golden/mcp, docs/GOLDEN_TESTS_PLAN.md) does not cover yet:
// the editor bridge (submits stored, the editor's base and head, one-pass stamps, editor windows),
// seams, merge hints and mirrors, entry caveats, C# and Go answers. Each goes when a golden row
// covers its promise.
const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { createImpactTools, NO_EDITOR_REASON } = require('../src/mcp/tools');
const { MAX_TEXT_CHARS } = require('../src/mcp/paging');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startServer, parseArgs, findRepoFor } = require('../src/mcp/server');
const { ToolError } = require('../src/mcp/paging');
// Cursor sets this for its terminals too; the lookup tests below name their own folders.
delete process.env.WORKSPACE_FOLDER_PATHS;

const REPO = '/repo';
const files = /** @type {Record<string, string>} */ ({
  '/repo/src/a.ts': 'export function save(x) {\n  return write(x);\n}\nfunction write(x) {}\n',
  '/repo/src/b.ts': 'import { save } from "./a";\nexport function handler() {\n  save(1);\n}\n',
  '/repo/pkg/c.go': 'package pkg\n\nfunc Run() {\n\thelper()\n}\n',
});
const posOf = (/** @type {string} */ file, /** @type {string} */ needle) => files[file].indexOf(needle);

/** The tool context of a small fake PR: a TypeScript function with one caller and a Go function. */
function fakeContext() {
  const save = {
    label: 'save', relPath: 'src/a.ts', file: '/repo/src/a.ts', namePos: posOf('/repo/src/a.ts', 'save'), startLine: 1, endLine: 3,
    baseSig: '(x) => void', headSig: '(x, y?) => void', kinds: [{ id: 'params', label: 'params' }], throwsAdded: [],
    callerState: 'resolved', callersComplete: true, callersIncompleteReason: null, testState: 'uncovered', tests: [],
    callers: [{ label: 'handler', file: '/repo/src/b.ts', pos: posOf('/repo/src/b.ts', 'handler'), test: false, callState: 'untouched', callSites: [{ start: posOf('/repo/src/b.ts', 'save(1)'), end: 0 }] }],
  };
  const run = { label: 'Run', relPath: 'pkg/c.go', file: '/repo/pkg/c.go', namePos: posOf('/repo/pkg/c.go', 'Run'), startLine: 3, endLine: 5, kinds: [{ id: 'body', label: 'body' }],
    callerState: 'unknown', callersComplete: false, callersIncompleteReason: 'Go callers from syntax only', callers: [] };
  const ids = [`src/a.ts#${save.namePos}`, `pkg/c.go#${run.namePos}`];
  const result = {
    base: { ref: 'origin/main', sha: 'abc' }, allChanged: [save, run], deleted: [],
    impactPaths: { [ids[0]]: { id: ids[0], entries: [{ type: 'http', name: 'GET /x', file: 'src/b.ts', depth: 1, via: ['save', 'handler'] }], summary: { ends: { entry: 1 } }, topPaths: [{ end: 'entry', via: ['save', 'handler'] }], complete: true, incompleteReasons: [] } },
  };
  const cards = {
    clusters: [
      { id: 'K1', label: 'save', members: [ids[0]], mirrorMembers: ['deno_dist/a.ts#9'], anchor: ids[0], files: ['src/a.ts'], stats: { members: 1 }, moved: [] },
      { id: 'K2', label: 'Run', members: [ids[1]], files: ['pkg/c.go'], stats: { members: 1 }, moved: [] },
    ],
    sweeps: [], seams: [{ type: 'call', clusters: ['K1', 'K2'] }],
    hints: [{ clusters: ['K1', 'K2'], strength: 2, evidence: [{ type: 'token', token: 'save' }] }],
    hintNotes: ['rare-token hints: capped'],
  };
  const tsResolver = {
    program: () => ({ getSourceFile: (/** @type {string} */ f) => (f.endsWith('.ts') ? {} : undefined) }),
    callerState: async () => ({ state: 'resolved', complete: true, callers: save.callers }),
    findReferences: () => ({ refs: [{ file: '/repo/src/b.ts', start: posOf('/repo/src/b.ts', 'save }'), end: 0 }, { file: '/repo/src/b.ts', start: posOf('/repo/src/b.ts', 'save(1)'), end: 0 }], failed: false }),
  };
  const goResolver = {
    callersLowerBound: true,
    callerState: async () => ({ state: 'unknown', complete: false, reason: 'Go callers from syntax only: test scope', callers: [] }),
  };
  const units = [
    { component: 'web', resolver: tsResolver, files: ['/repo/src/a.ts'] },
    { component: 'go', resolver: goResolver, files: ['/repo/pkg/c.go'], scopeNote: 'Go callers from syntax only: test scope' },
  ];
  return {
    ids,
    ctx: {
      repo: REPO, result, cards, units, notes: [],
      readText: (/** @type {string} */ f) => files[f] ?? null,
      diffOf: () => '@@ -1,3 +1,3 @@\n-export function save(x) {\n+export function save(x, y) {\n',
    },
  };
}

const fakeAnalysis = () => { const f = fakeContext(); return { impl: createImpactTools(f.ctx), ids: f.ids }; };

test('get_card and get_change shapes', async () => {
  const { impl, ids } = fakeAnalysis();
  const card = await impl.call('get_card', { id: 'K1' });
  assert.equal(card.members[0].label, 'save');
  assert.deepEqual(card.members[0].lines, [1, 3]);
  assert.equal(card.impact.entryPoints[0].name, 'GET /x');
  assert.equal(card.impact.entryPoints[0].caveat, undefined);
  assert.equal(card.complete, true);
  assert.equal(card.mergeHints[0].strength, 2);
  assert.equal(card.seams[0].type, 'call');
  const ch = await impl.call('get_change', { id: ids[0] });
  assert.equal(ch.headSig, '(x, y?) => void');
  assert.deepEqual(ch.callers[0], { label: 'handler', file: 'src/b.ts', line: 2, test: false, callState: 'untouched', callSiteLines: [3] });
  assert.match(ch.hunk, /save\(x, y\)/);
  assert.equal(ch.complete, true);
  const go = await impl.call('get_change', { id: ids[1] });
  assert.equal(go.complete, false);
  assert.deepEqual(go.reasons, ['Go callers from syntax only']);
  assert.equal(await impl.call('nope', {}), null);
});

test('an entry\'s caveat is carried by get_card, list_cards detail and impact paths', async () => {
  const f = fakeContext();
  Object.assign(f.ctx.result.impactPaths[f.ids[0]].entries[0], { caveat: 'prefix may come from the caller' });
  const impl = createImpactTools(f.ctx);
  assert.deepEqual((await impl.call('get_card', { id: 'K1' })).impact.entryPoints[0].caveat, 'prefix may come from the caller');
  const listed = await impl.call('list_cards', { detail: true });
  assert.deepEqual(listed.cards[0].entryPoints, [{ type: 'http', name: 'GET /x', caveat: 'prefix may come from the caller' }]);
  assert.equal((await impl.call('get_change', { id: f.ids[0] })).impactPaths.entries[0].caveat, 'prefix may come from the caller');
});

test('list_cards reports the cards and the limits of the analysis, hint notes included', async () => {
  const { impl } = fakeAnalysis();
  const r = await impl.call('list_cards', {});
  assert.deepEqual(r.cards.map((/** @type {any} */ k) => [k.id, k.members, k.mirrored]), [['K1', 1, 1], ['K2', 1, 0]]);
  assert.deepEqual(r.cards[0].entryTypes, { http: 1 });
  assert.deepEqual(r.limits, ['rare-token hints: capped'], 'a capped step is reported, not silent');
  assert.deepEqual([r.page, r.pages, r.total], [1, 1, 2]);
});

test('callers_of, find_references and impact_paths for any function, with completeness', async () => {
  const { impl } = fakeAnalysis();
  const callers = await impl.call('callers_of', { file: 'src/a.ts', line: 1, name: 'save' });
  assert.equal(callers.complete, true);
  assert.equal(callers.callers[0].label, 'handler');
  const refs = await impl.call('find_references', { file: 'src/a.ts', line: 1, name: 'save' });
  assert.equal(refs.referencesAreCallSitesOnly, false);
  assert.deepEqual(refs.refs.map((/** @type {any} */ r) => r.line), [1, 3]);
  const goRefs = await impl.call('find_references', { file: 'pkg/c.go', line: 3, name: 'Run' });
  assert.equal(goRefs.referencesAreCallSitesOnly, true);
  assert.equal(goRefs.complete, false);
  const goCallers = await impl.call('callers_of', { file: 'pkg/c.go', line: 3, name: 'Run' });
  assert.equal(goCallers.complete, false);
  assert.ok(goCallers.reasons.some((/** @type {string} */ r) => /lower bound/.test(r)));
  const paths = await impl.call('impact_paths', { file: 'src/a.ts', line: 4, name: 'write' });
  assert.equal(paths.target.name, 'write');
  assert.equal(typeof paths.complete, 'boolean');
  assert.ok(Array.isArray(paths.reasons));
  await assert.rejects(impl.call('callers_of', { file: 'src/a.ts', line: 2, name: 'save' }), /not on line 2/);
  await assert.rejects(impl.call('callers_of', { file: '../etc/passwd', line: 1, name: 'x' }), /repository-relative/);
  await assert.rejects(impl.call('callers_of', { file: 'src/x.py', line: 1, name: 'f' }), /cannot read/);
  await assert.rejects(impl.call('callers_of', { file: 'src/a.ts', line: 1, name: 'a b' }), /single identifier/);
  await assert.rejects(impl.call('callers_of', { file: 'src/a.ts', line: 99, name: 'save' }), /has 5 lines/);
  const noUnit = await impl.call('callers_of', { file: 'src/a.ts', line: 1, name: 'save' });
  assert.equal(noUnit.complete, true);
});

test('callers_of on a C# file answers from the C# unit, never from another language\'s (C6)', async () => {
  const f = fakeContext();
  const cs = '/repo/src/Codec.cs';
  const text = 'namespace N;\npublic class Codec\n{\n    public int Run() { return 1; }\n}\n';
  const asked = /** @type {string[]} */ ([]);
  const csResolver = {
    callersLowerBound: true,
    callerState: async (/** @type {string} */ file) => { asked.push(file); return { state: 'resolved', complete: false, reason: 'C# callers from syntax only: test scope', callers: [{ label: 'Svc.Go()', file: '/repo/src/b.ts', pos: 0, test: false, callSites: [] }] }; },
  };
  const ctx = { ...f.ctx, readText: (/** @type {string} */ p) => (p === cs ? text : f.ctx.readText(p)) };
  const query = { file: 'src/Codec.cs', line: 4, name: 'Run' };
  const without = await createImpactTools(ctx).call('callers_of', query);
  assert.deepEqual(without.callers, [], 'the Go and TypeScript units do not answer for it');
  assert.ok(without.reasons.some((/** @type {string} */ r) => /no csharp analysis is loaded/.test(r)), without.reasons.join('; '));
  const withUnit = await createImpactTools({ ...ctx, units: [...ctx.units, { component: 'cs', resolver: csResolver, files: [cs] }] }).call('callers_of', query);
  assert.deepEqual(asked, [cs]);
  assert.deepEqual(withUnit.callers.map((/** @type {any} */ c) => c.label), ['Svc.Go()']);
  assert.equal(withUnit.complete, false);
  assert.ok(withUnit.reasons.some((/** @type {string} */ r) => /lower bound/.test(r)));
});

test('validate_cards: every id once, mirrors count as their card, unknown ids and empty titles', async () => {
  const { impl, ids } = fakeAnalysis();
  assert.deepEqual(await impl.call('validate_cards', { answer: { cards: [{ title: 'All', members: [ids[0], 'deno_dist/a.ts#9', ids[1]] }] } }), { ok: true, errors: [], cards: 1 });
  const bad = await impl.call('validate_cards', { answer: { cards: [{ title: ' ', members: [ids[0], 'zzz#1'] }, { title: 'B', members: [ids[0]] }] } });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors, [
    'cards[0]: empty title',
    'cards[0]: unknown id "zzz#1"',
    `${ids[0]} is in more than one card: cards[0], cards[1]`,
    `1 change id(s) in no card: ${ids[1]}`,
  ]);
  assert.deepEqual((await impl.call('validate_cards', { answer: {} })).errors, ['answer.cards must be an array']);
});

// ---- the SDK over line streams -------------------------------------------------------

/**
 * A server on in-memory streams, with a fake analysis and (optionally) a fake editor bridge.
 * @param {{ connectBridge?: any, prepare?: any, base?: string }} [extra]
 */
/** Longest wait for one answer from a server under test. Unit: ms. Exhaustion: the request rejects. */
const ANSWER_TIMEOUT_MS = 5000;
/** Inputs of servers still open, so a test that fails before close() cannot keep the file alive. */
const openInputs = new Set();
test.after(() => { for (const input of openInputs) input.end(); });

function connect(/** @type {any} */ extra = {}) {
  const input = new PassThrough();
  openInputs.add(input);
  const output = new PassThrough();
  const f = fakeContext();
  let prepared = 0;
  let disposed = 0;
  const bases = /** @type {Array<string|undefined>} */ ([]);
  const server = startServer({
    options: { repo: REPO, ...(extra.base ? { base: extra.base } : {}), remote: 'origin', allowLocalBase: false, deadlineMs: 1000, ...(extra.options || {}) },
    input, output, ...(extra.findRepo ? { findRepo: extra.findRepo } : {}),
    ...(extra.headOf ? { headOf: extra.headOf } : {}), ...(extra.codeStamp ? { codeStamp: extra.codeStamp } : {}), ...(extra.onOutdated ? { onOutdated: extra.onOutdated } : {}),
    connectBridge: extra.connectBridge || (async () => null),
    prepare: extra.prepare || (async (/** @type {any} */ _o, /** @type {any} */ p) => {
      prepared++;
      bases.push(p.base);
      return { ctx: f.ctx, headSha: extra.headOf ? extra.headOf() : 'headsha', baseSha: 'basesha', dispose: () => { disposed++; } };
    }),
  });
  const waiting = new Map();
  let buf = '';
  output.setEncoding('utf8');
  output.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const m = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  let next = 1;
  const request = (/** @type {string} */ method, /** @type {any} */ params) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`no answer to ${method} within ${ANSWER_TIMEOUT_MS} ms`));
    }, ANSWER_TIMEOUT_MS);
    waiting.set(id, (/** @type {any} */ m) => { clearTimeout(timer); resolve(m); });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const call = async (/** @type {string} */ name, /** @type {any} */ args) => (await /** @type {any} */ (request('tools/call', { name, arguments: args }))).result;
  const handshake = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  };
  return {
    f, request, call, handshake, state: () => ({ prepared, disposed, bases }),
    /** End the agent's side as a client does; resolves when everything is released. */
    close: async () => { openInputs.delete(input); input.end(); await server.closed; },
  };
}

test('a 2026 client claims its protocol in _meta and still lists the tools', async () => {
  const c = connect();
  const list = /** @type {any} */ (await c.request('tools/list', { _meta: {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 't', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {},
  } }));
  assert.equal(list.result.tools.length, 14);
  await c.close();
});

/** A fake editor bridge that records what it is asked. */
function fakeBridge(/** @type {any} */ over = {}) {
  const seen = { submits: /** @type {any[]} */ ([]), closed: 0, contexts: 0 };
  const bridge = {
    context: async () => { seen.contexts++; return { repo: REPO, mode: 'pr', base: { ref: 'origin/dev', sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }, head: 'headsha' }; },
    submit: async (/** @type {string} */ kind, /** @type {any} */ payload, /** @type {any} */ meta) => { seen.submits.push({ kind, payload, meta }); return { stored: true }; },
    close: () => { seen.closed++; },
    ...over,
  };
  return { seen, connectBridge: async () => bridge };
}

test('submit_cards with an editor: checked, forwarded with the head and base, stored', async () => {
  const b = fakeBridge();
  const c = connect({ connectBridge: b.connectBridge });
  await c.handshake();
  const answer = { summary: ' whole PR ', cards: [{ title: ' Save and run ', members: [c.f.ids[0], 'deno_dist/a.ts#9', c.f.ids[1]], reason: 'both change together' }] };
  const r = await c.call('submit_cards', { answer, model: 'claude-opus-5-5' });
  assert.equal(r.isError, undefined);
  assert.deepEqual(r.structuredContent, { stored: true });
  assert.equal(b.seen.submits.length, 1);
  assert.deepEqual(b.seen.submits[0].meta, { head: 'headsha', base: 'basesha', agent: { client: 't', model: 'claude-opus-5-5', toolCalls: 1 } },
    'with who sent it, for the editor\'s usage counts: the MCP client\'s name, the model the agent named and its tool calls');
  assert.equal(b.seen.submits[0].kind, 'cards');
  assert.equal(b.seen.submits[0].payload.cards[0].title, 'Save and run', 'the normalised payload is forwarded');
  assert.equal(b.seen.submits[0].payload.summary, 'whole PR');
  assert.deepEqual(c.state().bases, ['bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'], 'the base is the editor\'s base commit (its ref may have moved since) when --base is absent');
  await c.close();
  assert.equal(b.seen.closed, 1, 'the bridge is closed on exit');
});

test('submit_cards with a behaviour review: stored; an affected name not in the facts is left out and said', async () => {
  const b = fakeBridge();
  const c = connect({ connectBridge: b.connectBridge });
  await c.handshake();
  const answer = { attention: [c.f.ids[0]], cards: [{ title: 'Save and run', members: c.f.ids }],
    changes: [{ id: c.f.ids[0], kind: 'changed', what: 'save takes y', affects: [{ name: 'handler', how: 'passes no y' }, { name: 'nobody', how: 'x' }] }] };
  const r = await c.call('submit_cards', { answer });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  assert.equal(r.structuredContent.stored, true);
  assert.match(r.structuredContent.notShown[0], /"nobody" is not a caller or entry point/);
  assert.deepEqual(b.seen.submits[0].payload.changes[0].affects, [{ name: 'handler', how: 'passes no y' }]);
  assert.deepEqual(b.seen.submits[0].payload.attention, [c.f.ids[0]]);
  await c.close();
});

test('submit_cards with errors: nothing is forwarded, the errors say what to fix', async () => {
  const b = fakeBridge();
  const c = connect({ connectBridge: b.connectBridge });
  await c.handshake();
  const r = await c.call('submit_cards', { answer: { cards: [{ title: 'Only save', members: [c.f.ids[0]] }] } });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /submit_cards rejected/);
  assert.match(r.content[0].text, /1 change id\(s\) in no card: pkg\/c\.go#/);
  assert.equal(b.seen.submits.length, 0);
  await c.close();
});

test('submit_callers: evidence is checked, the editor answer is relayed, editor errors become a tool error', async () => {
  const answers = [{ stored: true }, { stored: false, reason: 'the review is closed' }, { stored: false, errors: ['unknown function'] }];
  const b = fakeBridge({ submit: async () => answers.shift() });
  const c = connect({ connectBridge: b.connectBridge });
  await c.handshake();
  const fn = { file: 'src/a.ts', line: 1, name: 'save' };
  const good = { function: fn, callers: [{ file: 'src/b.ts', line: 3, name: 'handler', kind: 'call' }] };
  assert.deepEqual((await c.call('submit_callers', { answer: good })).structuredContent, { stored: true });
  assert.deepEqual((await c.call('submit_callers', { answer: good })).structuredContent, { stored: false, reason: 'the review is closed' });
  const rejected = await c.call('submit_callers', { answer: good });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /editor rejected the callers submission[\s\S]*unknown function/);
  const noEvidence = await c.call('submit_callers', { answer: { function: { file: 'src/a.ts', line: 4, name: 'write' }, callers: [{ file: 'src/b.ts', line: 2 }, { file: 'src/missing.ts', line: 1 }] } });
  assert.equal(noEvidence.isError, true);
  assert.match(noEvidence.content[0].text, /callers\[0\]: write is not mentioned on line 2/);
  assert.match(noEvidence.content[0].text, /callers\[1\]: src\/missing\.ts does not exist at the analysed head/);
  await c.close();
});

test('a bridge that fails is never fatal: connect failure, context failure, submit failure', async () => {
  // Connect fails: headless, base falls back to the default.
  const down = connect({ connectBridge: async () => { throw new Error('socket refused'); } });
  await down.handshake();
  const r = await down.call('submit_cards', { answer: { cards: [{ title: 'All', members: [...down.f.ids] }] } });
  assert.deepEqual(r.structuredContent, { stored: false, reason: NO_EDITOR_REASON });
  assert.deepEqual(down.state().bases, [undefined]);
  await down.close();
  // Context and submit throw: the analysis still runs and the agent is told it was not saved.
  const b = fakeBridge({ context: async () => { throw new Error('boom'); }, submit: async () => { throw new Error('socket closed'); } });
  const flaky = connect({ connectBridge: b.connectBridge });
  await flaky.handshake();
  const s = await flaky.call('submit_cards', { answer: { cards: [{ title: 'All', members: [...flaky.f.ids] }] } });
  assert.equal(s.isError, undefined);
  assert.equal(s.structuredContent.stored, false);
  assert.match(s.structuredContent.reason, /socket closed.*checked, not saved/);
  assert.deepEqual(flaky.state().bases, [undefined]);
  await flaky.close();
});

test('--base wins over the editor base', async () => {
  const b = fakeBridge();
  const c = connect({ connectBridge: b.connectBridge, base: 'release' });
  await c.handshake();
  await c.call('get_card', { id: 'K1' });
  assert.deepEqual(c.state().bases, ['release']);
  assert.equal(b.seen.contexts, 0, 'the editor is not asked for a base when --base is given');
  const listed = (await c.call('list_cards', {})).structuredContent;
  assert.equal(b.seen.contexts, 1, 'list_cards asks once, to say whether the review matches the editor');
  assert.equal(listed.review.editorHead, 'headsha');
  await c.close();
});

// ---- the real process ----------------------------------------------------------------

// ---- the default repository -----------------------------------------------------------

// ---- finding the repository when the start folder is in none -----------------------------

const sdkWithRoots = (/** @type {string[]|null} */ uris) => ({ server: {
  getClientCapabilities: () => (uris ? { roots: {} } : {}),
  listRoots: async () => ({ roots: (uris || []).map((uri) => ({ uri })) }),
} });
const tops = (/** @type {Record<string,string>} */ map) => (/** @type {string} */ dir) => map[dir] || null;

test('findRepoFor: the agent\'s one workspace repository, else the one editor window; several or none is an error', async () => {
  const toplevel = tops({ '/w/web': '/w/web', '/w/web/src': '/w/web', '/w/api': '/w/api', '/e/one': '/e/one', '/e/two': '/e/two' });
  const none = () => [];
  assert.deepEqual(await findRepoFor({ cwd: '/home', sdk: sdkWithRoots(['file:///w/web/src', 'file:///w/notes']), toplevel, editorRepos: none }),
    { repo: '/w/web', from: 'the agent\'s workspace folder' });
  await assert.rejects(findRepoFor({ cwd: '/home', sdk: sdkWithRoots(['file:///w/web', 'file:///w/api']), toplevel, editorRepos: () => [{ repo: '/e/one', askedAt: null }] }),
    (e) => e instanceof ToolError && /several git repositories; call select_repository with the repository to review \(one of: \/w\/api, \/w\/web\); do not change the MCP configuration/.test(e.message));
  // No roots from the agent: the editor window decides; one that is no longer a repository is skipped.
  assert.deepEqual(await findRepoFor({ cwd: '/home', sdk: sdkWithRoots(null), toplevel, editorRepos: () => [{ repo: '/e/one', askedAt: null }, { repo: '/gone', askedAt: null }] }),
    { repo: '/e/one', from: 'the only editor window with Impact Tree open' });
  assert.deepEqual((await findRepoFor({ cwd: '/home', sdk: sdkWithRoots(['https://x/y']), toplevel, editorRepos: () => [{ repo: '/e/two', askedAt: null }] })).repo, '/e/two');
  await assert.rejects(findRepoFor({ cwd: '/home', sdk: null, toplevel, editorRepos: () => [{ repo: '/e/one', askedAt: null }, { repo: '/e/two', askedAt: null }] }),
    (e) => e instanceof ToolError && /more than one editor window .*call select_repository .*one of: \/e\/one, \/e\/two/.test(e.message));
  await assert.rejects(findRepoFor({ cwd: '/home', sdk: sdkWithRoots([]), toplevel, editorRepos: none }),
    (e) => e instanceof ToolError && /this folder is not one\): \/home\. Also tried: none of the agent's workspace folders/.test(e.message));
  const failing = { server: { getClientCapabilities: () => ({ roots: {} }), listRoots: async () => { throw new Error('boom'); } } };
  await assert.rejects(findRepoFor({ cwd: '/home', sdk: failing, toplevel, editorRepos: none }), /workspace folders could not be read \(boom\)/);
});

test('not in a repository: a failed lookup is not kept; the next call looks again and analyses what it finds', async () => {
  let lookups = 0;
  const s = connect({
    options: { repo: '/home', notRepo: true },
    findRepo: async () => { lookups++; if (lookups === 1) throw new ToolError('not yet'); return { repo: REPO, from: 'test' }; },
  });
  await s.handshake();
  const first = await s.call('list_cards', {});
  assert.equal(first.isError, true);
  assert.equal(first.content[0].text, 'not yet');
  assert.equal(s.state().prepared, 0);
  const second = await s.call('list_cards', {});
  assert.ok(!second.isError, second.content[0].text);
  assert.equal(lookups, 2);
  assert.equal(s.state().prepared, 1);
  await s.close();
});

test('liveEditorRepos: only live, well-formed locks filed under their own repository', () => {
  const P = require('../src/mcp/bridge-protocol');
  const { liveEditorRepos } = require('../src/mcp/bridge-client');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'itl-'));
  fs.chmodSync(dir, 0o700);
  const lock = (/** @type {string} */ repo, /** @type {number} */ pid) => ({ version: 1, pid, repo, socket: path.join(dir, 'x.sock'), token: 'a'.repeat(64), startedAt: 1 });
  fs.writeFileSync(P.lockPathFor(dir, '/r/live'), JSON.stringify(lock('/r/live', process.pid)));
  fs.writeFileSync(P.lockPathFor(dir, '/r/dead'), JSON.stringify(lock('/r/dead', 2 ** 30)));
  fs.writeFileSync(P.lockPathFor(dir, '/r/bad'), '{not json');
  fs.writeFileSync(P.lockPathFor(dir, '/r/elsewhere'), JSON.stringify(lock('/r/other', process.pid)));   // filed under another name
  assert.deepEqual(liveEditorRepos({ lockDir: dir }), [{ repo: '/r/live', askedAt: null }]);
  fs.writeFileSync(P.lockPathFor(dir, '/r/live'), JSON.stringify({ ...lock('/r/live', process.pid), askedAt: 1234 }));
  assert.deepEqual(liveEditorRepos({ lockDir: dir }), [{ repo: '/r/live', askedAt: 1234 }]);
  fs.writeFileSync(P.lockPathFor(dir, '/r/live'), JSON.stringify({ ...lock('/r/live', process.pid), askedAt: 'soon' }));
  assert.deepEqual(liveEditorRepos({ lockDir: dir }), [], 'a lock with a malformed askedAt is not trusted');
  assert.deepEqual(liveEditorRepos({ lockDir: path.join(dir, 'missing') }), []);
});

test('findRepoFor: among several editor windows, the one where "Analyse with my agent" was pressed last in the past 30 minutes', async () => {
  const toplevel = tops({ '/e/one': '/e/one', '/e/two': '/e/two', '/e/three': '/e/three' });
  const now = () => 10_000_000;
  const editors = (/** @type {Array<number|null>} */ asked) => () => ['/e/one', '/e/two', '/e/three'].map((repo, i) => ({ repo, askedAt: asked[i] }));
  assert.deepEqual(await findRepoFor({ cwd: '/home', sdk: null, toplevel, now, editorRepos: editors([null, 9_000_000, 9_500_000]) }),
    { repo: '/e/three', from: 'the editor window where "Analyse with my agent" was pressed last' });
  // Pressed more than 30 minutes ago, or (clock skew) in the future: not counted.
  await assert.rejects(findRepoFor({ cwd: '/home', sdk: null, toplevel, now, editorRepos: editors([null, 10_000_000 - 31 * 60_000, 10_000_001]) }),
    (e) => e instanceof ToolError && /call select_repository/.test(e.message));
});

test('select_repository: names the repository when the server cannot tell; switching drops the analysis so far', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const make = (/** @type {string} */ name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `it-sel-${name}-`))); execFileSync('git', ['init', '-q'], { cwd: d }); return d; };
  const one = make('one'); const two = make('two');
  const seenRepos = /** @type {string[]} */ ([]);
  const s = connect({
    options: { repo: '/home', notRepo: true },
    findRepo: async () => { throw new ToolError('more than one editor window; call select_repository'); },
    prepare: async (/** @type {any} */ o) => { seenRepos.push(o.repo); return { ctx: fakeContext().ctx, headSha: 'h', baseSha: 'b', dispose: () => {} }; },
  });
  await s.handshake();
  assert.equal((await s.call('list_cards', {})).isError, true);
  const bad = await s.call('select_repository', { repo: 'relative/path' });
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /not a folder inside a git repository/);
  assert.deepEqual((await s.call('select_repository', { repo: path.join(one, '.') })).structuredContent, { repo: one, changed: true, head: null });
  assert.ok(!(await s.call('list_cards', {})).isError);
  assert.deepEqual((await s.call('select_repository', { repo: one })).structuredContent, { repo: one, changed: false, head: null });
  assert.deepEqual((await s.call('select_repository', { repo: two })).structuredContent, { repo: two, changed: true, head: null });
  assert.ok(!(await s.call('list_cards', {})).isError);
  assert.deepEqual(seenRepos, [one, two]);
  assert.equal(s.state().disposed, 0, 'the fake prepare above has its own dispose');
  await s.close();
});

test('list_cards with detail: members, entry points, seams and merge hints per card; without it, the short form', async () => {
  const s = connect();
  await s.handshake();
  const short = (await s.call('list_cards', {})).structuredContent;
  assert.equal(short.cards[0].memberList, undefined);
  const full = (await s.call('list_cards', { detail: true })).structuredContent;
  assert.equal(full.cards.length, short.cards.length);
  for (const c of full.cards) {
    assert.ok(Array.isArray(c.memberList) && c.memberList.length === Math.min(c.members, 40), c.id);
    assert.ok(c.memberList.every((/** @type {any} */ m) => typeof m.id === 'string' && typeof m.label === 'string'), c.id);
    assert.ok(Array.isArray(c.entryPoints) && typeof c.entryPointsTotal === 'number' && Array.isArray(c.seamsWith) && Array.isArray(c.mergeHints), c.id);
    assert.ok(!c.seamsWith.includes(c.id), 'a card has no seam with itself');
  }
  assert.ok(JSON.stringify(full).length <= MAX_TEXT_CHARS);
  await s.close();
});

// ---- following the review the editor shows -----------------------------------------------

const SHA1 = 'a'.repeat(40); const SHA2 = 'c'.repeat(40); const BASE1 = 'b'.repeat(40); const BASE2 = 'd'.repeat(40);

test('the review moved (new head): the analysis is made again; other tools and a stale submit say to call list_cards first', async () => {
  let head = SHA1;
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'origin/dev', sha: BASE1 }, head }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => head });
  await s.handshake();
  const first = (await s.call('list_cards', {})).structuredContent;
  assert.deepEqual(first.review, { head: SHA1, base: 'basesha', editorHead: SHA1, matchesEditor: true });
  const id = first.cards[0].id;
  head = SHA2;   // the user checked out another branch
  const stale = await s.call('submit_cards', { answer: { cards: [{ title: 't', members: s.f.ids }] } });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /review changed since the analysis was made \(head aaaaaaaa → cccccccc\).*call list_cards again before you submit/);
  assert.equal(b.seen.submits.length, 0, 'nothing is forwarded for the old review');
  assert.equal(s.state().disposed, 1, 'the old analysis is released');
  const again = (await s.call('list_cards', {})).structuredContent;
  assert.equal(s.state().prepared, 2);
  assert.deepEqual(again.review, { head: SHA2, base: 'basesha', editorHead: SHA2, matchesEditor: true });
  assert.ok(!(await s.call('get_card', { id })).isError, 'after list_cards the tools answer from the new analysis');
  await s.close();
});

test('the review moved (the editor\'s base commit changed): analysed again against the new base', async () => {
  let base = BASE1;
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'origin/main', sha: base }, head: SHA1 }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => SHA1 });
  await s.handshake();
  await s.call('list_cards', {});
  base = BASE2;
  const r = (await s.call('list_cards', {})).structuredContent;
  assert.match(r.review.reanalysed, /base bbbbbbbb → dddddddd/);
  assert.deepEqual(s.state().bases, [BASE1, BASE2]);
  await s.close();
});

// ---- one pass: cards written from the prompt's facts, stamped with their review ----------

test('one pass: a stamped submit_cards is the only call; the server analyses that review, checks and stores', async () => {
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'origin/dev', sha: BASE1 }, head: SHA1 }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => SHA1 });
  await s.handshake();
  const r = await s.call('submit_cards', { review: { head: SHA1, base: BASE1 }, answer: { cards: [{ title: 'Save and run', members: s.f.ids }] } });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  assert.deepEqual(r.structuredContent, { stored: true });
  assert.equal(s.state().prepared, 1);
  assert.deepEqual(s.state().bases, [BASE1]);
  assert.equal(b.seen.submits.length, 1);
  await s.close();
});

test('one pass: after the review moved, a submit stamped with the new review analyses it again and stores; a short stamp works', async () => {
  let head = SHA1;
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'origin/dev', sha: BASE1 }, head }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => head });
  await s.handshake();
  await s.call('list_cards', {});
  head = SHA2;
  const r = await s.call('submit_cards', { review: { head: SHA2.slice(0, 12), base: BASE1 }, answer: { cards: [{ title: 'Save and run', members: s.f.ids }] } });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  assert.deepEqual(r.structuredContent, { stored: true });
  assert.deepEqual([s.state().prepared, s.state().disposed], [2, 1]);
  assert.deepEqual(b.seen.submits[0].meta, { head: SHA2, base: 'basesha', agent: { client: 't', model: null, toolCalls: 2 } });
  await s.close();
});

test('one pass: a stamp for another head or another base is refused and nothing is saved', async () => {
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'origin/dev', sha: BASE1 }, head: SHA2 }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => SHA2 });
  await s.handshake();
  const answer = { cards: [{ title: 'Save and run', members: s.f.ids }] };
  const oldHead = await s.call('submit_cards', { review: { head: SHA1, base: BASE1 }, answer });
  assert.equal(oldHead.isError, true);
  assert.match(oldHead.content[0].text, /written for head aaaaaaaa, base bbbbbbbb, but \/repo is now at cccccccc.*select_repository.*Analyse with my agent/);
  const oldBase = await s.call('submit_cards', { review: { head: SHA2, base: BASE2 }, answer });
  assert.equal(oldBase.isError, true);
  assert.match(oldBase.content[0].text, /the editor now reviews against base bbbbbbbb\. Nothing was saved/);
  assert.equal(b.seen.submits.length, 0);
  assert.ok((await s.call('submit_cards', { review: { head: 'zz', base: BASE1 }, answer })).isError, 'a stamp that is not a commit id is refused by the schema');
  await s.close();
});

test('one pass without an editor: the stamp is checked against the analysis\'s own base', async () => {
  const f = fakeContext();
  const s = connect({ headOf: () => SHA1, prepare: async () => ({ ctx: f.ctx, headSha: SHA1, baseSha: BASE1, dispose: () => {} }) });
  await s.handshake();
  const answer = { cards: [{ title: 'Save and run', members: f.ids }] };
  const ok = await s.call('submit_cards', { review: { head: SHA1, base: BASE1 }, answer });
  assert.equal(ok.isError, undefined, JSON.stringify(ok));
  assert.equal(ok.structuredContent.stored, false, 'checked; no editor to save in');
  const bad = await s.call('submit_cards', { review: { head: SHA1, base: BASE2 }, answer });
  assert.match(bad.content[0].text, /the analysis here is against base bbbbbbbb/);
  await s.close();
});

test('list_cards says when the review does not match the editor (no editor: null)', async () => {
  const b = fakeBridge({ context: async () => ({ repo: REPO, mode: 'pr', base: { ref: 'x', sha: BASE1 }, head: SHA2 }) });
  const s = connect({ connectBridge: b.connectBridge, headOf: () => SHA1 });
  await s.handshake();
  // The editor shows another head than the checkout's: a moved review on the next call, and said here.
  const r = (await s.call('list_cards', {})).structuredContent;
  assert.equal(r.review.matchesEditor, false);
  await s.close();
  const h = connect({ headOf: () => SHA1 });
  await h.handshake();
  assert.deepEqual((await h.call('list_cards', {})).structuredContent.review, { head: SHA1, base: 'basesha', editorHead: null, matchesEditor: null });
  await h.close();
});

test('outdated code: once the extension\'s files change, every tool says to restart the server', async () => {
  let stamp = 'v1';
  let restarts = 0;
  // Under the supervisor this hook exits the process (exit code 75) and the call is resent to a new server.
  const s = connect({ codeStamp: () => stamp, onOutdated: () => { restarts++; } });
  await s.handshake();
  assert.ok(!(await s.call('list_cards', {})).isError);
  stamp = 'v2';
  for (const name of ['list_cards', 'get_card']) {
    const r = await s.call(name, name === 'get_card' ? { id: 'K1' } : {});
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /updated after this MCP server started.*turn it off and on.*Do not stop its process by hand/);
  }
  assert.equal(restarts, 2, 'the restart hook runs before each refusal');
  await s.close();
});

test('WORKSPACE_FOLDER_PATHS: the window\'s one repository wins over guessing among editor windows', async () => {
  const toplevel = tops({ '/w/web': '/w/web', '/w/web/src': '/w/web', '/w/api': '/w/api' });
  assert.equal(parseArgs([], { cwd: '/', toplevel, workspaceFolders: '/w/web' }).repo, '/w/web');
  assert.equal(parseArgs([], { cwd: '/', toplevel, workspaceFolders: '/w/web' }).notRepo, undefined);
  assert.equal(parseArgs([], { cwd: '/', toplevel, workspaceFolders: '/w/web,/w/api' }).notRepo, true, 'several: not guessed here');
  assert.equal(parseArgs([], { cwd: '/', toplevel, workspaceFolders: 'relative/dir' }).notRepo, true);
  const editors = () => [{ repo: '/e/one', askedAt: 1 }];
  assert.deepEqual(await findRepoFor({ cwd: '/', sdk: null, toplevel, editorRepos: editors, workspaceFolders: '/w/web/src' }),
    { repo: '/w/web', from: 'the editor window\'s workspace folder' });
  await assert.rejects(findRepoFor({ cwd: '/', sdk: null, toplevel, editorRepos: editors, workspaceFolders: '/w/web:/w/api' }),
    (e) => e instanceof ToolError && /editor window has several git repositories; call select_repository .*\/w\/api, \/w\/web/.test(e.message));
});

test('get_change (C7 F1): `searchFailed` only when the caller search failed', async () => {
  const f = fakeContext();
  const run = /** @type {any} */ (f.ctx.result.allChanged[1]);
  const ask = async () => /** @type {any} */ (await createImpactTools(f.ctx).call('get_change', { id: f.ids[1] }));
  const plain = await ask();
  assert.equal('searchFailed' in plain, false);
  run.callersSearchFailed = true;
  const failed = await ask();
  assert.equal(failed.searchFailed, true);
  assert.equal('retryPending' in failed, false, 'no caller retry runs in the MCP server');
});
