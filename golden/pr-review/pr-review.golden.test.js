// @ts-check
'use strict';
// Runs the pull request review scenarios (scenarios.js, SPEC.md): the extension in a window
// (golden/harness/window.js) against a scripted GitHub. Every row that acts gets a window of its
// own; rows that only look share one per fixture.

const { describe, it, after } = require('node:test');
const { openWindow, endHosts, pause } = require('../harness/window');
const { expectMatch, expectNoSecrets, unordered } = require('../harness/expect');
const { SECRETS } = require('../harness/system');
const { scenarios: single, START } = require('./scenarios');
const { sequences } = require('./sequences');

const scenarios = [...sequences, ...single];

/** Windows open at once: each is a process that parses TypeScript and runs git, so two leave a developer's machine usable. */
const WINDOWS = 2;
/** How long an outcome may take to show once everything is quiet, milliseconds. */
const SETTLE = 1500;

/** Runs a step: `[op, args]`. @param {any} w @param {[string, any?]} step */
async function step(w, [op, args]) {
  if (op === 'github') { w.github.change(args); return; }
  if (op === 'fault') { w.github.fault(args); return; }
  if (op === 'repair') { w.github.clearFaults(); return; }
  if (op === 'then') { await outcome(`${w.where} > ${args.at}`, w, args); return; }
  if (op === 'release') { w.github.release(); await w.quiet(); return; }
  if (op === 'git') { require('node:child_process').execFileSync('git', args, { cwd: w.root, stdio: 'ignore' }); return; }
  await w.act(op, args);
}

/** `{head}`, `{base}` in expected strings are the pull request's commits. @param {any} v @param {any} github @returns {any} */
function named(v, github) {
  if (typeof v === 'string') return v.replace(/\{(head|base)\}/g, (_, k) => github[k]);
  if (Array.isArray(v)) return v.map((x) => named(x, github));
  if (!v || typeof v !== 'object' || v instanceof RegExp) return v;
  return Object.fromEntries(Reflect.ownKeys(v).map((k) => [k, named(v[k], github)]));
}

/**
 * What the diff of `file` must draw for the threads GitHub holds: the rule itself, so a sequence
 * checks it after every step without repeating it. @param {any[]} threads @param {string} file
 */
const drawnFrom = (threads, file) => threads.filter((t) => t.path === file && t.line && !t.outdated).map((t) => {
  const posted = t.comments.some((/** @type {string} */ c) => !/^\S+ \(pending\): /.test(c));
  return { side: t.side, lines: t.startLine ? `${t.startLine}-${t.line}` : `${t.line}`, label: !posted ? 'Pending' : t.resolved ? 'Resolved' : 'Unresolved',
    comments: t.comments.map((/** @type {string} */ c) => { const m = /** @type {RegExpExecArray} */ (/^(\S+?)(?: \(pending\))?: ([\s\S]*)$/.exec(c)); return { by: m[1], body: m[2], editing: false }; }) };
});

/** Words without the spaces between them: how far apart a page draws two words is not promised. @param {string} s */
const packed = (s) => s.replace(/\s+/g, '');

/** @param {string} where @param {any} w @param {any} then */
async function check(where, w, then) {
  const { page, github, saysNothing, drawn, ...rest } = named(then, w.github);
  delete rest.at;
  if (drawn) expectMatch(`${where} (threads against GitHub)`, await w.ask('threads'), unordered(drawnFrom(w.github.snapshot().threads, drawn)));
  if (page) {
    const { shows = [], hides = [], ...controls } = page;
    const seen = await w.ask('page');
    const has = (/** @type {string|RegExp} */ x) => (x instanceof RegExp ? x.test(seen.text) : packed(seen.text).includes(packed(x)));
    const missing = shows.filter((/** @type {any} */ x) => !has(x)), extra = hides.filter(has);
    if (missing.length || extra.length) throw new Error(`${where}: the page ${missing.length ? `lacks ${missing.join(' and ')}` : `shows ${extra.join(' and ')}`}:\n  ${seen.text}`);
    expectMatch(`${where} (page)`, seen, controls);
  }
  if (github) expectMatch(`${where} (GitHub)`, w.github.snapshot(), github);
  if (saysNothing) {
    const said = (await w.ask('window')).messages.filter((/** @type {string} */ m) => /^(error|warning|modal)/.test(m));
    if (said.length) throw new Error(`${where}: expected no message, got ${said.join(' | ')}`);
  }
  for (const [what, expected] of Object.entries(rest)) {
    const [op] = what.split(' ', 1), arg = what.slice(op.length + 1);
    const file = { path: arg.replace('@base', ''), side: arg.endsWith('@base') ? 'LEFT' : 'RIGHT' };
    expectMatch(`${where} (${what})`, await w.ask(op, op === 'rowActions' || op === 'onDisk' ? arg : file), expected);
  }
}

/** The outcome, once everything is quiet; what it says must also still hold a moment later. @param {string} where @param {any} w @param {any} then */
async function outcome(where, w, then) {
  for (const until = Date.now() + SETTLE; ;) {
    try { await check(where, w, then); break; } catch (e) {
      if (Date.now() > until) throw e;
      await pause(25);
    }
  }
  await w.quiet();
  await check(where, w, then);
  expectNoSecrets(where, await w.written(), SECRETS);
}

/** @param {import('./scenarios').Row} row */
async function open({ given, from, id, name }) {
  const w = Object.assign(await openWindow(given), { where: `${id} ${name}` });
  try { for (const s of START[from]) await step(w, s); } catch (e) { await w.close(false); throw e; }
  return w;
}

describe('pull request review', { concurrency: WINDOWS }, () => {
  // Rows that only look at one state share a window; the last of them closes it, so that its process opens the next.
  const stateOf = (/** @type {any} */ row) => (row.when.length ? null : JSON.stringify([row.given, row.from]));
  /** @type {Map<string, { left: number, window?: Promise<any> }>} */
  const shared = new Map();
  for (const key of scenarios.map(stateOf)) if (key) shared.set(key, { left: (shared.get(key)?.left ?? 0) + 1 });
  after(endHosts);
  // Rows of one state stand together, so that few windows are open at a time.
  for (const row of [...scenarios.filter((r) => r.when.length), ...[...shared.keys()].flatMap((key) => scenarios.filter((r) => stateOf(r) === key))]) {
    const where = `${row.id} ${row.name}`;
    it(`${where} [${row.req}]`, async () => {
      if (!row.when.length) {
        const state = /** @type {{ left: number, window?: Promise<any> }} */ (shared.get(/** @type {string} */ (stateOf(row))));
        state.window ??= open(row);
        try { await outcome(where, await state.window, row.then); } finally { if (--state.left === 0) await state.window.then((w) => w.close(), () => {}); }
        return;
      }
      const w = await open(row);
      let clean = false;
      try {
        for (const s of row.when) await step(w, s);
        await outcome(where, w, row.then);
        clean = true;
      } finally { await w.close(clean); }
    });
  }
});
