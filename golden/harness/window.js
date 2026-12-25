// @ts-check
'use strict';
// One editor window with the extension, a clone of the scripted GitHub's repository, and that
// GitHub. Every action waits until it is possible, as a person does, and then until the window
// and GitHub are quiet; nothing sleeps for a fixed time to let something happen.

const fs = require('node:fs');
const path = require('node:path');
const { fork, execFileSync } = require('node:child_process');
const { SECRETS, IMPL, childEnv, privateTmp, TYPESCRIPT_PACKAGE } = require('./system');
const { repoFor } = require('./repo');
const { startGitHub } = require('./github');

/** How long an action or an expected outcome may take, milliseconds: a slow machine's, not a limit of the system. */
const PATIENCE = 20000;
const pause = (/** @type {number} */ ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * macOS's /usr/bin/git looks the real one up on every start, 25 ms against 8; windows start git
 * all the time, so they find the real one first on their PATH. Only git: nothing else moves.
 */
function realGit() {
  const bin = path.join(shared, 'bin');
  fs.mkdirSync(bin);
  if (process.platform !== 'darwin') return bin;
  try {
    const real = execFileSync('xcrun', ['-f', 'git'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    fs.symlinkSync(real, path.join(bin, 'git'));
    execFileSync(path.join(bin, 'git'), ['--exec-path'], { stdio: 'ignore' });
  } catch { fs.rmSync(path.join(bin, 'git'), { force: true }); }
  return bin;
}

/** Folders of this run, shared by its windows: clones to copy, and Node's compile cache. */
const shared = privateTmp();
process.on('exit', () => fs.rmSync(shared, { recursive: true, force: true }));
process.env.PATH = `${realGit()}${path.delimiter}${process.env.PATH}`;
/** @type {Map<string, { origin: string, clone: string }>} */
const fixtures = new Map();

/**
 * A fixture's two sides, built once: the repository GitHub holds (`main`, and the pull request's
 * head at refs/pull/7/head) and the reviewer's clone of it, on `main`, to be copied. The
 * clone's remote is github.com, reached through a stand-in for ssh.
 * @param {import('./repo').RepoSpec} spec
 */
function fixtureOf(spec) {
  const key = JSON.stringify(spec);
  const known = fixtures.get(key);
  if (known) return known;
  const origin = repoFor({ ...spec, branch: 'discount', typescript: false });
  const clone = path.join(shared, `clone-${fixtures.size}`);
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
  git(origin, 'update-ref', 'refs/pull/7/head', 'discount');
  git(shared, 'clone', '-q', '--branch', 'main', '--single-branch', origin, clone);
  const ssh = `${clone}-ssh.sh`;
  fs.writeFileSync(ssh, `#!/bin/sh\nexec git upload-pack '${origin}'\n`, { mode: 0o755 });
  for (const [k, v] of [['user.email', 'golden@example.com'], ['user.name', 'golden'], ['remote.origin.url', 'git@github.com:acme/shop.git'], ['core.sshCommand', ssh], ['ssh.variant', 'simple']]) git(clone, 'config', k, v);
  // Few files, as every window copies them: one pack, and none of the samples and logs.
  git(clone, 'repack', '-adq');
  git(clone, 'pack-refs', '--all');
  for (const unused of ['hooks', 'logs', 'info']) fs.rmSync(path.join(clone, '.git', unused), { recursive: true, force: true });
  fs.mkdirSync(path.join(clone, 'node_modules'));
  fs.symlinkSync(TYPESCRIPT_PACKAGE, path.join(clone, 'node_modules', 'typescript'), 'junction');
  const fixture = { origin, clone };
  fixtures.set(key, fixture);
  return fixture;
}

/**
 * A process that opens windows, one at a time. Loading the extension and TypeScript costs more than
 * a scenario, so one that closed its window cleanly opens the next.
 */
function startHost() {
  const tmp = privateTmp();
  const child = fork(path.join(__dirname, 'editor', 'host.js'), [], { cwd: shared, silent: true, execArgv: [],
    env: childEnv(tmp, { NODE_PATH: path.join(__dirname, 'editor', 'packages'), NODE_COMPILE_CACHE: path.join(shared, 'compiled') }) });
  let output = '';
  child.stdout?.on('data', (d) => { output += d; });
  child.stderr?.on('data', (d) => { output += d; });
  let ended = '';
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
  const waiting = new Map();
  child.on('message', (/** @type {any} */ m) => {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (!w) return;
    if (m.error) w.reject(Object.assign(new Error(m.notYet || m.error), { notYet: m.notYet !== undefined })); else w.resolve(m.value);
  });
  child.on('exit', (code, signal) => { ended = `the extension host ended (${signal || code}): ${output.slice(-2000)}`; for (const w of waiting.values()) w.reject(new Error(ended)); waiting.clear(); });
  let ids = 0;
  /** @param {string} op @param {any} [args] @returns {Promise<any>} */
  const ask = (op, args) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error(ended)); return; }
    waiting.set(++ids, { resolve, reject });
    child.send({ id: ids, op, args });
  });
  return { ask, output: () => output, end() { child.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); } };
}
/** Processes whose window is closed. @type {Array<ReturnType<typeof startHost>>} */
const idle = [];
/** Ends the processes kept for reuse; call it when no more windows are needed. */
const endHosts = () => { for (const h of idle.splice(0)) h.end(); };

/**
 * @param {{ repo: import('./repo').RepoSpec, github?: import('./github').GitHubSpec, settings?: Record<string, any>, signedIn?: string|null, scopes?: string[] }} given
 *   `scopes`: what the editor says the sign-in may do, default what GitHub grants it.
 */
async function openWindow({ repo, github: spec, settings = {}, signedIn = 'rev', scopes = (spec && spec.scopes) || ['repo'] }) {
  const tmp = privateTmp();
  const { origin, clone } = fixtureOf(repo);
  const github = await startGitHub({ origin, spec });
  const root = path.join(tmp, 'shop');
  fs.cpSync(clone, root, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  const host = idle.pop() || startHost();
  const { ask } = host;

  /** Until nothing runs: no request at GitHub (one it holds does not count), no command under way. */
  async function quiet() {
    const until = Date.now() + PATIENCE;
    for (let calm = 0, seen = -1; calm < 3;) {
      const { busy, problems } = await ask('ping');
      if (problems.length) throw new Error(`the extension failed: ${problems.join('\n')}`);
      const broken = github.problem();
      if (broken) throw broken;
      const { active, requests } = github.activity();
      calm = (busy && !github.holding()) || active || requests !== seen ? 0 : calm + 1;
      seen = requests;
      if (Date.now() > until) throw new Error(`still running after ${PATIENCE} ms (commands ${busy}, requests ${active})`);
      await pause(4);
    }
  }
  /** @param {string} op @param {any} [args] */
  async function act(op, args) {
    for (const until = Date.now() + PATIENCE; ;) {
      try { const v = await ask(op, args); await quiet(); return v; } catch (e) {
        if (!(/** @type {any} */ (e).notYet) || Date.now() > until) throw new Error(`${op} ${JSON.stringify(args)}: ${/** @type {Error} */ (e).message}`, { cause: e });
        await pause(15);
      }
    }
  }
  await ask('start', { github: github.url, impl: IMPL, root, storage: path.join(tmp, 'storage'), signedIn, scopes, token: SECRETS.GITHUB_TOKEN,
    settings: { 'impactTree.prewarm': false, ...settings } });
  await quiet();
  return {
    github, root, ask, act, quiet, PATIENCE,
    /** Everything the extension wrote, for the leak scan. */
    written: async () => host.output() + await ask('written'),
    /** Closes the window. @param {boolean} [clean] false after a failure: the process is not used again. */
    async close(clean = true) {
      let failed = null;
      try { await ask('stop'); } catch (e) { failed = e; }
      if (clean && !failed) idle.push(host); else host.end();
      await github.close();
      fs.rmSync(tmp, { recursive: true, force: true });
      if (clean && failed) throw failed;
    },
  };
}

module.exports = { openWindow, endHosts, pause };
