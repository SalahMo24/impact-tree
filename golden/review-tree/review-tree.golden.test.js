// @ts-check
'use strict';
// Runs the scenarios of the review tree's rows (scenarios.js, SPEC.md). Rows only read, so each review
// (reviews.js) is opened once and all its rows look at it.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { describe, it, after } = require('node:test');
const { openWindow, endHosts } = require('../harness/window');
const { expectMatch, expectNoSecrets } = require('../harness/expect');
const { SECRETS } = require('../harness/system');
const { reviews } = require('./reviews');
const { scenarios } = require('./scenarios');

/** Windows open at once, as for the pull request rows. */
const WINDOWS = 2;

/** @param {string} root @param {Record<string, string|null>} files */
function write(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(root, rel);
    if (text === null) { fs.rmSync(file); continue; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** @param {import('./reviews').Review} review */
async function open({ base, change, pull, fault, beside, settings, then = [] }) {
  const w = await openWindow({ repo: { base, change }, settings: { 'impactTree.mode': 'working', ...settings } });
  try {
    if (fault) w.github.fault(fault);
    if (pull) { await w.act('answers', ['Preview impact']); await w.act('clickRow', '#7'); } else {
      const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', w.root, ...args], { stdio: 'ignore' });
      if (beside) git('checkout', '-qb', 'work');
      write(w.root, change);
      if (beside) { git('add', '-A'); git('commit', '-qm', 'change'); write(w.root, beside); }
      await w.act('palette', 'Refresh');
    }
    for (const [op, args] of then) await w.act(op, args);
  } catch (e) { await w.close(false); throw e; }
  return w;
}

describe('the rows of the review tree', { concurrency: WINDOWS }, () => {
  after(endHosts);
  for (const [name, review] of Object.entries(reviews)) {
    describe(name, () => {
      /** @type {ReturnType<typeof open>|undefined} */
      let opened;
      after(async () => { const w = opened && await opened.catch(() => null); if (w) { expectNoSecrets(name, await w.written(), SECRETS); await w.close(); } });
      for (const row of scenarios.filter((s) => s.review === name)) {
        const where = `${row.id} ${row.name}`;
        it(`${where} [${row.req}]`, async () => {
          const w = await (opened ||= open(review));
          if (row.tree) expectMatch(`${where} (tree)`, await w.ask('outline', { under: row.under }), row.tree);
          for (const [label, line] of Object.entries(row.rows || {})) expectMatch(`${where} (${label})`, await w.ask('line', label), line);
          for (const [label, { has = [], lacks = [], ...marks }] of Object.entries(row.hover || {})) {
            const { text, ...shown } = await w.ask('hover', label);
            expectMatch(`${where} (hover of ${label}: ${text})`, { missing: has.filter((x) => !text.includes(x)), extra: lacks.filter((x) => text.includes(x)), ...shown }, { missing: [], extra: [], ...marks });
          }
          for (const [label, { menu, ...place }] of Object.entries(row.opens || {})) {
            expectMatch(`${where} (menu of ${label})`, await w.ask('rowActions', label), menu || []);
            await w.act('clickRow', label);
            expectMatch(`${where} (click on ${label})`, (await w.ask('window')).editor, place);
          }
        });
      }
    });
  }
});
