// @ts-check
'use strict';
// One editor window with the extension, a clone of the scripted GitHub's repository, and that
// GitHub. Every action waits until it is possible, as a person does, and then until the window
// and GitHub are quiet; nothing sleeps for a fixed time to let something happen.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork, execFileSync } = require('node:child_process');
const { SECRETS, IMPL, childEnv, privateTmp, TYPESCRIPT_PACKAGE } = require('./system');
const { repoFor, onceFor } = require('./repo');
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

/** The folder of this run, shared by its windows. */
const shared = privateTmp();
process.on('exit', () => fs.rmSync(shared, { recursive: true, force: true }));
process.env.PATH = `${realGit()}${path.delimiter}${process.env.PATH}`;
/** @type {Map<string, { origin: string, clone: string, untouched: string }>} */
const fixtures = new Map();

/** What changes in a clone as soon as git or an editor writes to it. @param {string} clone */
const stateOf = (clone) => JSON.stringify([clone, path.join(clone, '.git'), path.join(clone, '.git', 'refs')].map((dir) => [fs.statSync(dir).mtimeMs, fs.readdirSync(dir)]));

/**
 * A fixture's two sides, built once: the repository GitHub holds (`main`, and the pull request's
 * head at refs/pull/7/head, a second one's at refs/pull/8/head) and the reviewer's clone of it, on `main`, to be copied. The
 * clone's remote is github.com, reached through a stand-in for ssh.
 * @param {import('./repo').RepoSpec} spec
 */
function fixtureOf(spec) {
  const key = JSON.stringify(spec);
  const known = fixtures.get(key);
  if (known) return known;
  const origin = repoFor({ ...spec, branch: 'discount', typescript: false });
  // The version changes when what is made here does: a kept clone is never rebuilt.
  const clone = onceFor(['review clone 2', origin, TYPESCRIPT_PACKAGE], (dir) => {
    const git = (/** @type {string[]} */ ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['-C', origin, 'update-ref', 'refs/pull/7/head', 'discount']);
    if (spec.second) execFileSync('git', ['-C', origin, 'update-ref', 'refs/pull/8/head', 'smaller']);
    git('clone', '-q', '--branch', 'main', '--single-branch', origin, '.');
    for (const [k, v] of [['user.email', 'golden@example.com'], ['user.name', 'golden'], ['remote.origin.url', 'git@github.com:acme/shop.git'], ['ssh.variant', 'simple'], ['core.sshCommand', `sh -c "exec git upload-pack '${origin}'"`]]) git('config', k, v);
    // Few files, as windows copy them: one pack, and none of the samples and logs.
    git('repack', '-adq');
    git('pack-refs', '--all');
    for (const unused of ['hooks', 'logs', 'info']) fs.rmSync(path.join(dir, '.git', unused), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.symlinkSync(TYPESCRIPT_PACKAGE, path.join(dir, 'node_modules', 'typescript'), 'junction');
  });
  const fixture = { origin, clone, untouched: stateOf(clone) };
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
    env: childEnv(tmp, { NODE_PATH: path.join(__dirname, 'editor', 'packages'), NODE_COMPILE_CACHE: path.join(os.tmpdir(), 'impact-tree-golden', 'compiled') }) });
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
 * @param {{ repo: import('./repo').RepoSpec, github?: import('./github').GitHubSpec, settings?: Record<string, any>, signedIn?: string|null, scopes?: string[], ownClone?: boolean, storage?: boolean }} given
 *   `scopes`: what the editor says the sign-in may do, default what GitHub grants it.
 *   `ownClone`: something here writes to the clone. Windows that only read it share one, and closing one checks that.
 *   `storage`: the editor gives the extension a folder for this workspace, as it does when a folder is open.
 */
async function openWindow({ repo, github: spec, settings = {}, signedIn = 'rev', scopes = (spec && spec.scopes) || ['repo'], ownClone = true, storage = true }) {
  const tmp = privateTmp();
  const { origin, clone, untouched } = fixtureOf(repo);
  let github = await startGitHub({ origin, spec });
  const root = ownClone ? path.join(tmp, 'shop') : clone;
  if (ownClone) fs.cpSync(clone, root, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  const host = idle.pop() || startHost();
  const { ask } = host;

  /** Until nothing runs, seen twice: no command, git process, file access or request; one that GitHub holds, and the command waiting for it, do not count. */
  async function quiet() {
    const until = Date.now() + PATIENCE;
    for (;;) {
      const before = github.activity().requests;
      const { busy, working, requests: sent, problems } = await ask('ping', { held: github.holding() });
      if (problems.length) throw new Error(`the extension failed: ${problems.join('\n')}`);
      const broken = github.problem();
      if (broken) throw broken;
      const { active, requests } = github.activity();
      if (!busy && !working && !active && sent <= github.holding() && requests === before) return;
      if (Date.now() > until) throw new Error(`still running after ${PATIENCE} ms (commands ${busy}, requests ${active || sent}, processes or files ${working})`);
      await pause(1);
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
  const start = (reopen = false) => ask('start', { reopen, github: github.url, impl: IMPL, root, storage: storage ? path.join(tmp, 'storage') : null, signedIn, scopes, token: SECRETS.GITHUB_TOKEN,
    settings: { 'impactTree.prewarm': false, ...settings } });
  await start();
  await quiet();
  return {
    get github() { return github; }, root, ask, act, quiet, PATIENCE,
    /** Closes the window and opens the same folder again. */
    async reopen() { await ask('stop'); await start(true); await quiet(); },
    /** Everything the extension wrote, for the leak scan. */
    written: async () => host.output() + await ask('written'),
    /**
     * Hands the window to the next scenario: tidied, and on another GitHub with the same commits.
     * @param {import('./github').GitHubSpec} [spec]
     * @param {boolean} [reopen] the tab was used, so it is closed and opened again
     * @returns {Promise<boolean>} false when something of the last scenario is left: use another window
     */
    async next(spec, reopen = false) {
      const last = github;
      last.clearFaults();
      last.release();
      await act('tidy');
      if ((await ask('leftovers')).length) return false;
      github = await startGitHub({ origin, spec });
      await ask('next', { github: github.url });
      await last.close();
      if (reopen) { await ask('closeTab'); await act('palette', 'Open pull request tab'); }
      await act('click', 'Refresh');
      if (reopen) await ask('next', { github: github.url });
      return !(await ask('leftovers', { viewed: !!(spec && spec.viewed) })).length;
    },
    /** Closes the window. @param {boolean} [clean] false after a failure: the process is not used again. */
    async close(clean = true) {
      let failed = null;
      try { await ask('stop'); } catch (e) { failed = e; }
      if (clean && !failed) idle.push(host); else host.end();
      await github.close();
      if (clean && !failed && !ownClone && stateOf(clone) !== untouched) failed = new Error('this window changed the clone it shares: it needs `ownClone`');
      fs.rmSync(tmp, { recursive: true, force: true });
      if (clean && failed) throw failed;
    },
  };
}

module.exports = { openWindow, endHosts, pause };
