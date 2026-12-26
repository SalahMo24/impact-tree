// @ts-check
'use strict';
// Runs the pull request review scenarios (scenarios.js, SPEC.md): the extension in a window
// (golden/harness/window.js) against a scripted GitHub. The rows of one
// task (merging, commenting, ...) run one after another in one window, put back in order between two
// rows. A row that fails, or leaves something that cannot be put back, ends the window, and the
// next row opens a new one, so one failure does not hide the rows after it.

const { describe, it, after } = require('node:test');
const { openWindow, endHosts, pause } = require('../harness/window');
const { expectMatch, expectNoSecrets, unordered } = require('../harness/expect');
const { SECRETS } = require('../harness/system');
const { scenarios: single, START, OPEN_CART } = require('./scenarios');
const { sequences } = require('./sequences');

const scenarios = [...sequences, ...single];

/** Windows open at once. More finish hardly sooner on 6 cores and make the machine hard to use meanwhile. */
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
  if (op === 'reopen') { await w.reopen(); return; }
  if (op === 'git') { require('node:child_process').execFileSync('git', args, { cwd: w.root, stdio: 'ignore' }); return; }
  await w.act(op, args);
}

/** `{head}`, `{base}` in expected strings are the pull request's commits, `{head8}` the second one's. @param {any} v @param {any} github @returns {any} */
function named(v, github) {
  if (typeof v === 'string') return v.replace(/\{(head8|head|base)\}/g, (_, k) => github[k]);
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
  const { page, github, saysNothing, drawn, drawn8, ...rest } = named(then, w.github);
  delete rest.at;
  if (drawn) expectMatch(`${where} (threads against GitHub)`, await w.ask('threads'), unordered(drawnFrom(w.github.snapshot().threads, drawn)));
  if (drawn8) expectMatch(`${where} (threads against GitHub's #8)`, await w.ask('threads'), unordered(drawnFrom(w.github.snapshot().second.threads, drawn8)));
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

/** Whether a row changes the clone, which windows otherwise share. @param {import('./scenarios').Row} row */
const writesClone = ({ from, when }) => /^checkout/.test(from) || when.some(([op]) => op === 'git' || op === 'edit');

/** @param {import('./scenarios').Row} row */
async function open(row) {
  const w = await openWindow({ ...row.given, ownClone: writesClone(row) });
  try { for (const s of START[row.from]) await step(w, s); } catch (e) { await w.close(false); throw e; }
  return w;
}

/** The tasks a reviewer has, by the first letters of a row's ID. */
const TASKS = { loading: ['TAB', 'NET'], reading: ['SHOW', 'CHK'], merging: ['MRG', 'MSQ'], finishing: ['SUB', 'DSQ'], commenting: ['CMT', 'THR', 'TSQ'], suggesting: ['SUG', 'SSQ', 'CAL'], viewing: ['VWD', 'VSQ'], moving: ['PSQ'] };
/**
 * The task a row belongs to: rows that start from the same review of the same repository, in one window, one
 * after another. A checkout costs a second, so all rows that need one are one task. Null: a window of its own,
 * for rows about opening a review, and for a sign-in GitHub treats differently.
 * @param {import('./scenarios').Row} row
 */
function taskOf(row) {
  const { github = {}, repo, settings = {} } = row.given;
  if (row.from === 'list' || github.scopes || row.then.window?.tabs) return null;
  const checkout = /^checkout/.test(row.from), area = row.id.split('-')[0];
  const task = checkout ? 'checking out' : Object.entries(TASKS).find(([, areas]) => areas.includes(area))?.[0];
  return JSON.stringify([task, repo, settings, writesClone(row)]);
}
/** Whether the window has left the review it started with, which `tidy` does not undo. @param {import('./scenarios').Row} row */
const leaves = (row) => row.when.some(([op, args]) => op === 'git' || op === 'reopen' || (op === 'clickRow' && args === 'Review something else…'));
/** Rows by task, the longest first: the last to finish is then a short one. @type {Array<import('./scenarios').Row[]>} */
const tasks = (() => {
  /** @type {Map<string, import('./scenarios').Row[]>} */
  const by = new Map();
  for (const row of scenarios) { const key = taskOf(row) ?? row.id; by.set(key, [...(by.get(key) || []), row]); }
  return [...by.values()].map((rows) => [...rows.filter((r) => !leaves(r)), ...rows.filter(leaves)]).sort((a, b) => cost(b) - cost(a));
})();
/** @param {import('./scenarios').Row[]} rows */
function cost(rows) { return rows.length + (/^checkout/.test(rows[0].from) ? 30 : 0); }

describe('pull request review', { concurrency: WINDOWS }, () => {
  /** Windows between two rows; empty at the end, unless only some rows were run. @type {Set<any>} */
  const waiting = new Set();
  after(async () => { for (const w of waiting) await w.close(); endHosts(); });
  for (const rows of tasks) {
    describe(rows.length > 1 ? `${JSON.parse(/** @type {string} */ (taskOf(rows[0])))[0]}, from ${rows[0].id}` : rows[0].id, { concurrency: 1 }, () => {
      /** The window the last row left and whether that row used the tab. A row that failed leaves none, so the next still says its own truth. @type {{ w: any, used: boolean }|null} */
      let left = null;
      for (const row of rows) {
        const where = `${row.id} ${row.name}`;
        it(`${where} [${row.req}]`, async () => {
          const from = left;
          left = null;
          waiting.delete(from?.w);
          let w = null;
          if (from) { if (await from.w.next(row.given.github, from.used)) w = from.w; else await from.w.close(); }
          if (w && /diff$/i.test(row.from)) await step(w, OPEN_CART);
          w ??= await open(row);
          w.where = where;
          let clean = false;
          try {
            for (const s of row.when) await step(w, s);
            await outcome(where, w, row.then);
            clean = true;
          } finally {
            if (clean && !leaves(row) && row !== rows[rows.length - 1]) {
              left = { w, used: row.when.some(([op]) => ['click', 'choose', 'type', 'closeTab', 'palette'].includes(op)) };
              waiting.add(w);
            } else await w.close(clean);
          }
        });
      }
    });
  }
});
