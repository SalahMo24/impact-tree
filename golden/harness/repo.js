// @ts-check
'use strict';
// Git repositories for scenarios, built from literals: a base commit on `main`, a branch
// commit on top (the pull request), and optional uncommitted edits. Built once per content
// hash under the OS temp folder and reused read-only across rows and runs; a row that must
// change a repository asks for its own copy (`fresh: true`).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { TYPESCRIPT_PACKAGE } = require('./system');

/**
 * @typedef {object} RepoSpec
 * @property {Record<string, string>} base files committed on `main`
 * @property {Record<string, string|null>} change files the branch commits (null deletes)
 * @property {Record<string, string|null>} [second] files a second branch, `smaller`, commits on `main`
 * @property {Record<string, string|null>} [uncommitted] edits left in the working tree
 * @property {string} [branch] default `feature`
 * @property {boolean} [typescript] link the TypeScript package into node_modules (default true)
 */

/** @param {string} dir @param {Record<string, string|null>} files */
function write(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(dir, rel);
    if (text === null) { fs.rmSync(p, { force: true }); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
}

/** @param {string} dir @param {RepoSpec} spec */
function build(dir, spec) {
  const git = (/** @type {string[]} */ args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '-q', '--initial-branch=main']);
  git(['config', 'user.email', 'golden@example.com']);
  git(['config', 'user.name', 'golden']);
  git(['config', 'commit.gpgsign', 'false']);
  write(dir, { '.gitignore': 'node_modules\n', ...spec.base });
  git(['add', '-A']);
  git(['commit', '-qm', 'base']);
  for (const [branch, files] of /** @type {Array<[string, Record<string, string|null>|undefined]>} */ ([['smaller', spec.second], [spec.branch || 'feature', spec.change]])) {
    if (!files) continue;
    git(['checkout', '-qb', branch, 'main']);
    write(dir, files);
    git(['add', '-A']);
    git(['commit', '-qm', 'change']);
  }
  if (spec.uncommitted) write(dir, spec.uncommitted);
  if (spec.typescript !== false) {
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.symlinkSync(TYPESCRIPT_PACKAGE, path.join(dir, 'node_modules', 'typescript'), 'junction');
  }
}

/** @type {Map<string, string>} */
const built = new Map();

/**
 * The repository for a spec, built on first use.
 * @param {RepoSpec} spec
 * @param {{ fresh?: boolean }} [opts] fresh: a private copy the row may change
 * @returns {string} absolute path of the working tree
 */
function repoFor(spec, opts = {}) {
  if (opts.fresh) {
    const dir = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'it-golden-repo-'))), 'repo');
    build(dir, spec);
    return dir;
  }
  return onceFor([spec, TYPESCRIPT_PACKAGE], (dir) => build(dir, spec));
}

/**
 * A folder built once per content and kept for later runs, read-only from then on.
 * @param {any} content everything the result depends on
 * @param {(dir: string) => void} make fills `dir`, which it creates
 * @returns {string} absolute path of the folder
 */
function onceFor(content, make) {
  const hash = crypto.createHash('sha256').update(JSON.stringify([content, process.version])).digest('hex').slice(0, 12);
  const cached = built.get(hash);
  if (cached) return cached;
  const home = path.join(fs.realpathSync(os.tmpdir()), 'impact-tree-golden', hash);
  const ready = path.join(home, '.ready');
  if (!fs.existsSync(ready)) {
    // Built beside the final name, then renamed: a half-built repository is never reused.
    const tmp = `${home}.${process.pid}`;
    fs.rmSync(tmp, { recursive: true, force: true });
    make(path.join(tmp, 'repo'));
    fs.writeFileSync(path.join(tmp, '.ready'), '');
    try { fs.renameSync(tmp, home); } catch (e) {
      if (!fs.existsSync(ready)) throw e;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  const dir = path.join(home, 'repo');
  built.set(hash, dir);
  return dir;
}

module.exports = { repoFor, onceFor };
