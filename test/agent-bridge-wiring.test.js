'use strict';
// The bridge to the user's agent in the extension: started with the window when
// `impactTree.cardsAndAgent` is on; off (the default), nothing of the agent or the cards runs. Deactivating stops it and removes its lock file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { withEnv, localResult, pull } = require('./extension-env');
const { connectBridge } = require('../src/mcp/bridge-client');

const until = async (cond) => { for (let i = 0; i < 300; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('timed out'); };

/** Runs `fn` with the OS temp folder (where the bridge keeps its lock files) set to a new short folder. */
async function inOwnTmp(fn) {
  const saved = process.env.TMPDIR;
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'itw-'));
  process.env.TMPDIR = own;
  try { await fn(path.join(own, 'impact-tree-bridge')); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; }
}
const locks = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')) : []);

const HIDDEN = ['openReview', 'analyseWithAgent', 'connectAgent', 'disconnectAgent'].map((c) => `impactTree.${c}`);

test('by default no bridge starts, no cards or entry points are asked for, and the hidden commands do not exist', () => inOwnTmp((dir) => withEnv(async (env) => {
  const cardWork = [];
  const work = (name) => async () => { cardWork.push(name); return {}; };
  env.hooks.cardsEngine = { gatherLocalCardFacts: work('local'), gatherRemoteCardFacts: work('remote'), buildCardsFromFacts: () => ({ cards: [] }), addHints: async (c) => c };
  await env.refresh();
  assert.equal(env.seen.analyzeOptions.at(-1).impactPaths, false);
  await env.preview(pull(7));
  assert.deepEqual(env.seen.remoteImpactPaths, [false]);
  assert.deepEqual(cardWork, []);
  assert.deepEqual(locks(dir), []);
  assert.equal(env.seen.contexts['impactTree.cardsAndAgent'], false);
  assert.equal(env.commentController('impactTree.agent'), undefined);
  for (const id of HIDDEN) assert.throws(() => env.run(id), TypeError, id);
  assert.deepEqual(env.seen.errors, []);
})));

test('the manifest: the setting is off by default, and everything it turns on is hidden without it', () => {
  const { contributes } = require('../package.json');
  assert.equal(contributes.configuration.properties['impactTree.cardsAndAgent'].default, false);
  for (const id of HIDDEN) assert.deepEqual(contributes.menus.commandPalette.filter((m) => m.command === id).map((m) => m.when), ['impactTree.cardsAndAgent'], id);
  const row = contributes.menus['view/item/context'].filter((m) => /^impactTree\.(openReview|chooseAgent)/.test(m.command));
  assert.ok(row.length > 5);
  for (const m of row) assert.match(m.when, /&& impactTree\.cardsAndAgent$/, m.command);
});

test('changing the setting offers to reload the window, since it is read at startup', () => withEnv(async (env) => {
  env.changeSetting('prewarm', true);
  assert.deepEqual(env.seen.infos, []);
  env.changeSetting('cardsAndAgent', true);
  assert.match(env.seen.infos.at(-1), /reload the window/);
}));

test('the bridge starts with the window and answers with the review shown', () => inOwnTmp((dir) => withEnv(async (env) => {
  env.hooks.localResult = (o) => localResult(o);
  await env.refresh();
  await until(() => locks(dir).length === 1);
  const client = await connectBridge({ repo: env.dir, lockDir: dir });
  assert.ok(client);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: env.dir, encoding: 'utf8' }).trim();
  const ctx = await client.context();
  assert.equal(ctx.head, head);
  assert.equal(ctx.repo, fs.realpathSync(env.dir));
  client.close();
}, { settings: { cardsAndAgent: true } })));

test('deactivating stops a running bridge', () => inOwnTmp((dir) => withEnv(async (env) => {
  await until(() => locks(dir).length === 1);
  env.dispose();
  await until(() => locks(dir).length === 0);
  assert.equal(await connectBridge({ repo: env.dir, lockDir: dir }), null);
}, { settings: { cardsAndAgent: true } })));
