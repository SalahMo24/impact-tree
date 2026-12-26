// @ts-check
'use strict';
// Runs the scenarios of sending feedback (scenarios.js, SPEC.md), each in a window of its own: a
// row closes and reopens its window, so windows are not shared.

const fs = require('node:fs');
const path = require('node:path');
const { describe, it, after } = require('node:test');
const { openWindow, endHosts, pause } = require('../harness/window');
const { expectMatch, expectNoSecrets } = require('../harness/expect');
const { SECRETS } = require('../harness/system');
const { SHOP } = require('../pr-review/repos');
const { scenarios } = require('./scenarios');

/** Windows open at once, as for the pull request rows. */
const WINDOWS = 2;

/** @typedef {Awaited<ReturnType<typeof openWindow>>} Window */

const gate = (/** @type {Window} */ w) => path.join(w.root, '.git', 'golden-gate');
/** Asks again until it is possible, without waiting for the window to be quiet, which it is not while a save is stopped. @param {Window} w @param {() => any} attempt */
async function soon(w, attempt) {
  for (const until = Date.now() + w.PATIENCE; ;) {
    try { return await attempt(); } catch (e) {
      if (!(/** @type {any} */ (e).notYet) || Date.now() > until) throw e;
      await pause(15);
    }
  }
}

/** @type {Record<string, (w: Window, args: any) => any>} */
const steps = {
  pause: (w) => fs.writeFileSync(gate(w), ''),
  paused: (w) => soon(w, () => { if (!fs.existsSync(`${gate(w)}.reached`)) throw Object.assign(new Error('the save did not stop'), { notYet: true }); }),
  during: (w, [op, args]) => soon(w, () => w.ask(op, args)),
  async resume(w) { fs.rmSync(gate(w)); await w.quiet(); },
  async write(w, text) { fs.writeFileSync(path.join(w.root, 'src', 'price.ts'), text); await w.act('reload', { path: 'src/price.ts' }); },
  block: (w) => fs.writeFileSync(path.join(w.root, '.impact-tree'), ''),
};
/** @param {Window} w @param {[string, any?]} step */
const step = (w, [op, args]) => (steps[op] ? steps[op](w, args) : w.act(op, args));

/** The review every row starts from. @param {import('./scenarios').Row} row */
async function open(row) {
  const { settings = {}, storage } = row.given || {};
  const w = await openWindow({ repo: SHOP, storage, settings: { 'impactTree.mode': 'working', 'impactTree.agent': 'clipboard', ...settings } });
  try {
    // A clean filter of the repository's own runs when git reads a changed file into a snapshot; it waits at the gate.
    const info = path.join(w.root, '.git', 'info');
    fs.mkdirSync(info, { recursive: true });
    fs.writeFileSync(path.join(info, 'attributes'), '*.ts filter=gate\n');
    fs.appendFileSync(path.join(w.root, '.git', 'config'), `[filter "gate"]\n\tclean = "g='${gate(w)}'; if [ -e \\"$g\\" ]; then : > \\"$g.reached\\"; while [ -e \\"$g\\" ]; do sleep 0.02; done; fi; cat"\n`);
    fs.writeFileSync(path.join(w.root, 'src', 'price.ts'), 'export function price(n: number): number {\n  return n + 1;\n}\n');
    await w.act('palette', 'Refresh');
    await w.act('clickRow', 'price.ts');
    await w.act('commentsOf', 'feedback for your agent');
    await w.act('openBox', { path: 'src/price.ts', from: 2 });
    await w.act('send', { thread: '', text: 'original', title: 'Add feedback' });
  } catch (e) { await w.close(false); throw e; }
  return w;
}

/** @param {string} root */
function roundFiles(root) {
  const dir = path.join(root, '.impact-tree', 'feedback');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => fs.readFileSync(path.join(dir, f), 'utf8')) : [];
}

describe('sending feedback', { concurrency: WINDOWS }, () => {
  after(endHosts);
  for (const row of scenarios) {
    const where = `${row.id} ${row.name}`;
    it(`${where} [${row.req}]`, async () => {
      const w = await open(row);
      let clean = false;
      try {
        for (const s of row.when) await step(w, s);
        const { rounds, tree, threads, window, reopened } = row.then;
        if (rounds) {
          const files = roundFiles(w.root);
          expectMatch(`${where} (round files)`, files.map((text, i) => ({
            missing: (rounds[i]?.has || []).filter((/** @type {string} */ x) => !text.includes(x)), extra: (rounds[i]?.lacks || []).filter((/** @type {string} */ x) => text.includes(x)),
          })), rounds.map(() => ({ missing: [], extra: [] })));
        }
        if (tree) expectMatch(`${where} (tree)`, await w.ask('tree'), tree);
        if (threads) expectMatch(`${where} (threads)`, await w.ask('threads'), threads);
        if (window) expectMatch(`${where} (window)`, await w.ask('window'), window);
        expectNoSecrets(where, await w.written(), SECRETS);
        if (reopened) { await w.reopen(); await w.act('palette', 'Refresh'); expectMatch(`${where} (reopened)`, await w.ask('tree'), reopened); }
        clean = true;
      } finally { fs.rmSync(gate(w), { force: true }); await w.close(clean); }
    });
  }
});
