// @ts-check
'use strict';
// Runs the MCP golden scenarios (scenarios.js, SPEC.md). Every row goes through the public entry
// point only: `impact-tree mcp` as a process (golden/harness/system.js names the program). One
// process per session serves the rows that share it; rows that end their process get one of their own.

const test = require('node:test');
const path = require('node:path');
const { startMcp, runMcpToExit } = require('../harness/mcp');
const { repoFor } = require('../harness/repo');
const { SECRETS, privateTmp } = require('../harness/system');
const { expectMatch, expectNoSecrets } = require('../harness/expect');
const { scenarios, SESSIONS } = require('./scenarios');
const { SHOP } = require('./repos');

/**
 * @param {import('./scenarios').Session} session
 * @returns {import('../harness/mcp').McpProcess}
 */
function start(session) {
  const repo = session.repo ? repoFor(session.repo) : null;
  const args = session.args.map((a) => (a === '{repo}' && repo ? repo : a));
  /** @type {string|undefined} */
  let cwd;
  if (session.cwd === 'repo' && repo) cwd = repo;
  else if (session.cwd === 'subfolder' && repo) cwd = path.join(repo, 'src', 'orders');
  else if (session.cwd === 'empty') cwd = privateTmp();
  return startMcp(args, { cwd });
}

/**
 * Ids by function label, read once per process from list_cards (ids are opaque).
 * @param {import('../harness/mcp').McpProcess} p
 * @returns {Promise<{ change: Map<string, string>, card: Map<string, string> }>}
 */
async function idsOf(p) {
  const r = await p.call('list_cards', { detail: true, pageSize: 200 });
  if (r.isError) throw new Error(`list_cards for ids: ${r.text}`);
  const change = new Map();
  const card = new Map();
  for (const c of r.data.cards) for (const m of c.memberList) { change.set(m.label, m.id); card.set(m.label, c.id); }
  return { change, card };
}

/**
 * Replaces placeholders in strings, recursively: `$change:<label>`, `$card:<label>` (or
 * `$change{<label>}` for a label with punctuation), `{shopRepo}`.
 * @param {any} v @param {() => Promise<{ change: Map<string, string>, card: Map<string, string> }>} ids
 * @returns {Promise<any>}
 */
async function resolve(v, ids) {
  if (typeof v === 'string') {
    if (v === '{shopRepo}') return repoFor(SHOP);
    if (!/\$(change|card)[:{]/.test(v)) return v;
    const known = await ids();
    return v.replace(/\$(change|card)(?::([\w$]+)|\{([^}]+)\})/g, (_, kind, simple, braced) => {
      const label = simple || braced;
      const id = (kind === 'change' ? known.change : known.card).get(label);
      if (!id) throw new Error(`no ${kind} for ${label}`);
      return id;
    });
  }
  if (Array.isArray(v)) return Promise.all(v.map((x) => resolve(x, ids)));
  if (v && typeof v === 'object' && !(v instanceof RegExp)) {
    /** @type {any} */
    const out = {};
    for (const k of Object.keys(v)) out[k] = await resolve(v[k], ids);
    for (const s of Object.getOwnPropertySymbols(v)) out[s] = await resolve(v[s], ids);
    return out;
  }
  return v;
}

/**
 * Checks one answer against `then` (data or error).
 * @param {string} where @param {import('../harness/mcp').ToolAnswer} answer @param {any} then
 */
function checkAnswer(where, answer, then) {
  if ('error' in then) {
    if (!answer.isError) throw new Error(`${where}: expected an error, got ${answer.text.slice(0, 300)}`);
    expectMatch(where, answer.text, then.error);
    if (then.errorCode !== undefined) expectMatch(`${where} (error code)`, answer.data, { error: { code: then.errorCode } });
    return;
  }
  if (answer.isError) throw new Error(`${where}: expected an answer, got the error ${answer.text.slice(0, 300)}`);
  expectMatch(where, answer.data, then.data);
  if (then.textUnder !== undefined && answer.text.length >= then.textUnder) throw new Error(`${where}: answer text is ${answer.text.length} characters, not under ${then.textUnder}`);
}

/**
 * @param {import('./scenarios').Row} row @param {import('../harness/mcp').McpProcess} p
 * @param {() => Promise<{ change: Map<string, string>, card: Map<string, string> }>} ids
 */
async function runRow(row, p, ids) {
  const where = `${row.id} ${row.name}`;
  const when = row.when;
  const then = await resolve(row.then, ids);
  if (when.initialize) { expectMatch(where, p.initResult, then.data); return; }
  if (when.kinds) {
    // Change kinds by function label, from list_cards (R-MCP-64): one row per language.
    const r = await p.call('list_cards', { detail: true, pageSize: 200 });
    if (r.isError) throw new Error(`${where}: ${r.text}`);
    /** @type {Record<string, string[]>} */
    const kinds = {};
    for (const c of r.data.cards) for (const m of c.memberList) kinds[m.label] = m.kinds;
    expectMatch(where, kinds, then.data);
    return;
  }
  if (when.toolsList) {
    const m = await p.request('tools/list', {});
    expectMatch(where, m.result.tools, then.data);
    return;
  }
  const steps = when.steps || [{ tool: when.tool, args: when.args }];
  let answer = null;
  for (const s of steps) answer = await p.call(s.tool, await resolve(s.args, ids));
  if (when.end) {
    const exit = when.end === 'SIGTERM' ? await p.signal('SIGTERM') : await p.end();
    expectMatch(where, exit, then.exit);
  } else if (answer) checkAnswer(where, answer, then);
  expectNoSecrets(where, p.output(), SECRETS);
}

/** @type {Map<string, import('./scenarios').Row[]>} */
const bySession = new Map();
for (const row of scenarios) {
  const key = row.session || '';
  if (!bySession.has(key)) bySession.set(key, []);
  /** @type {import('./scenarios').Row[]} */ (bySession.get(key)).push(row);
}

// Rows that run `mcp <argv>` to its exit, each its own process.
for (const row of bySession.get('') || []) {
  test(`${row.id} ${row.name} [${row.requirement}]`, async () => {
    const r = await runMcpToExit(row.when.exitWith);
    const where = `${row.id} ${row.name}`;
    expectMatch(where, { code: r.code }, row.then.exit);
    if (row.then.output) expectMatch(where, r.output, row.then.output);
    expectNoSecrets(where, r.output, SECRETS);
  });
}

for (const [key, rows] of bySession) {
  if (!key) continue;
  const session = SESSIONS[key];
  if (!session) throw new Error(`unknown session ${key}`);
  test.describe(`session ${key}`, { concurrency: false }, () => {
    if (session.own) {
      for (const row of rows) {
        test(`${row.id} ${row.name} [${row.requirement}]`, async () => {
          const p = start(session);
          try {
            await p.handshake();
            /** @type {any} */
            let known = null;
            await runRow(row, p, async () => (known ||= await idsOf(p)));
          } finally { p.child.kill('SIGKILL'); }
        });
      }
      return;
    }
    /** @type {any} */
    let p = null;
    /** @type {any} */
    let known = null;
    test.before(async () => {
      p = start(session);
      await p.handshake();
    });
    test.after(async () => {
      if (!p) return;
      const exit = await p.end();
      expectNoSecrets(`session ${key}`, p.output(), SECRETS);
      // A shared process ends cleanly when its input closes (R-MCP-4).
      expectMatch(`session ${key} exit`, exit, { code: 0 });
    });
    for (const row of rows) {
      test(`${row.id} ${row.name} [${row.requirement}]`, () => runRow(row, p, async () => (known ||= await idsOf(p))));
    }
  });
}

