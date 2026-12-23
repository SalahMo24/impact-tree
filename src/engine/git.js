'use strict';
const path = require('path');
const { execFileSync, execFile, spawn } = require('child_process');
const { FAILURE_CODES, failure } = require('./reason-codes');

// A fetch can wait on the network or on a credential prompt nobody will ever answer.
// Run it off the extension host's thread, with a deadline and prompts disabled.
const FETCH_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: process.env.GIT_ASKPASS || '' };
const DEFAULT_FETCH_TIMEOUT_MS = 60000;

// Shared by each command's synchronous and asynchronous form, so the two cannot drift.
// Paths git's batch protocol can carry (no newline), each once; the others go one by one.
const batchablePaths = (relPaths) => [...new Set(relPaths)].filter((p) => !/[\n\r]/.test(p));
/** `git cat-file --batch` output, for `paths` in order: Map(path -> text | null). */
function parseCatFileBatch(buf, paths, out) {
  let at = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, at);
    if (nl === -1) { out.set(p, null); continue; }
    const header = buf.toString('utf8', at, nl);
    at = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header);
    if (!m) { out.set(p, null); continue; }          // "<spec> missing" / "ambiguous"
    const size = Number(m[2]);
    out.set(p, m[1] === 'blob' ? buf.toString('utf8', at, at + size) : null);
    at += size + 1;                                  // content is followed by a newline
  }
  return out;
}
/** `git cat-file --batch-check` output, for `paths` in order: Map(path -> blob id | null). */
function parseCatFileCheck(text, paths, out) {
  const lines = text.split('\n');
  paths.forEach((p, i) => {
    const m = /^([0-9a-f]+) (\w+) \d+$/.exec(lines[i] || '');   // "<spec> missing" otherwise
    out.set(p, m && m[2] === 'blob' ? m[1] : null);
  });
  return out;
}
/** `git status --porcelain -z --untracked-files=all` output. */
function parseWorktreeStatus(text) {
  const tok = text.split('\0');
  const dirty = [];
  const untracked = [];
  for (let i = 0; i < tok.length; i++) {
    const entry = tok[i];
    if (!entry) continue;
    const code = entry.slice(0, 2);
    if (code === '??') untracked.push(entry.slice(3));
    else dirty.push(entry);
    if (code[0] === 'R' || code[0] === 'C') i++;   // -z puts a rename's old path in its own field
  }
  return { dirty, untracked };
}
const WORKTREE_STATUS_ARGS = ['-c', 'core.quotePath=false', 'status', '--porcelain', '-z', '--untracked-files=all'];

/**
 * @param {string} repo Repository root; every command runs there.
 * @param {{ objectDirs?: string[], env?: Record<string, string> }} [options]
 *   `objectDirs`: absolute object directories git may read besides the repository's own
 *   (`GIT_ALTERNATE_OBJECT_DIRECTORIES`), e.g. snapshot stores. `env`: extra environment for
 *   every command, e.g. `GIT_INDEX_FILE`. Both empty: the process environment is inherited as is.
 */
function makeGit(repo, { objectDirs = [], env: extraEnv = {} } = {}) {
  for (const d of objectDirs) {
    if (typeof d !== 'string' || !path.isAbsolute(d)) throw new TypeError(`objectDirs must be absolute paths, got ${JSON.stringify(d)}`);
  }
  const fixed = { ...extraEnv, ...(objectDirs.length ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: objectDirs.join(path.delimiter) } : {}) };
  const hasFixed = Object.keys(fixed).length > 0;
  // undefined (inherit) unless something has to be added, so the default path is unchanged.
  const envFor = (callEnv) => (hasFixed || callEnv ? { ...process.env, ...fixed, ...callEnv } : undefined);
  const git = (args, opts = {}) => {
    const { quiet, env, ...rest } = opts;
    return execFileSync('git', args, { cwd: repo, maxBuffer: 1 << 28, encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'pipe'], env: envFor(env), ...rest });
  };
  /** @param {string[]} args @param {{ timeoutMs?: number, env?: Record<string, string|undefined> }} [options] @returns {Promise<string>} */
  const rawAsync = (args, { timeoutMs = 0, env } = {}) => new Promise((resolve, reject) => {
    execFile('git', args, { cwd: repo, maxBuffer: 1 << 28, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', env: envFor(env) },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (err.killed) err.message = `git ${args[0]} timed out after ${Math.round(timeoutMs / 1000)}s`;
        else if (stderr) err.message = String(stderr).trim().split('\n').pop();
        reject(err);
      });
  });
  /**
   * A git command off the extension host's thread: resolves with its output (a string, or a
   * Buffer with `binary`), rejects as `raw` throws (stderr's last line as the message).
   * `input` is written to its stdin. Same buffer limit as `raw`.
   * @param {string[]} args
   * @param {{ input?: string, binary?: boolean, maxBuffer?: number, env?: Record<string, string> }} [options]
   * @returns {Promise<any>}
   */
  const run = (args, { input, binary = false, maxBuffer = 1 << 28, env } = {}) => new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: repo, env: envFor(env) ?? process.env, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let stderr = '';
    let failed = null;
    child.stdout.on('data', (b) => {
      size += b.length;
      if (size > maxBuffer && !failed) { failed = new Error(`git ${args[0]}: output above ${maxBuffer} bytes`); child.kill('SIGKILL'); return; }
      chunks.push(b);
    });
    child.stderr.on('data', (b) => { if (stderr.length < 65536) stderr += b; });
    // A git that cannot start may emit no 'close'; a promise settles once, so both may reject.
    child.on('error', (e) => { failed = failed || e; reject(failed); });
    child.on('close', (code) => {
      if (failed) return reject(failed);
      if (code !== 0) return reject(failure(FAILURE_CODES.GIT_FAILED, stderr.trim().split('\n').pop() || `git ${args[0]} exited with ${code}`));
      const out = Buffer.concat(chunks);
      resolve(binary ? out : out.toString('utf8'));
    });
    if (input != null) {
      child.stdin.on('error', () => { /* the exit code reports it */ });
      child.stdin.end(input);
    }
  });
  const tryRun = async (/** @type {string[]} */ args) => { try { return await run(args); } catch { return null; } };
  // The asynchronous forms of the commands below, for work on the extension host's thread:
  // each `git` start costs tens of milliseconds, and the synchronous form blocks the UI that long.
  const async = {
    raw: run,
    tryRaw: tryRun,
    async revParse(/** @type {string} */ ref) { const o = await tryRun(['rev-parse', ref]); return o == null ? null : o.trim(); },
    async mergeBase(/** @type {string} */ a, /** @type {string} */ b) { const o = await tryRun(['merge-base', a, b]); return o == null ? null : o.trim(); },
    async isShallow() { return (await tryRun(['rev-parse', '--is-shallow-repository']))?.trim() === 'true'; },
    async currentBranch() { return (await run(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(); },
    async worktreeStatus() { return parseWorktreeStatus(await run(WORKTREE_STATUS_ARGS)); },
    /** As `showMany`. @param {string} rev @param {string[]} relPaths @returns {Promise<Map<string, string|null>>} */
    async showMany(rev, relPaths) {
      const out = new Map();
      const batchable = batchablePaths(relPaths);
      const one = async (/** @type {string} */ p) => tryRun(['show', `${rev}:${p}`]);
      for (const p of relPaths) if (!batchable.includes(p)) out.set(p, await one(p));
      if (!batchable.length) return out;
      let buf;
      try { buf = await run(['cat-file', '--batch'], { input: batchable.map((p) => `${rev}:${p}\n`).join(''), binary: true, maxBuffer: 1 << 30 }); }
      catch { for (const p of batchable) out.set(p, await one(p)); return out; }
      return parseCatFileBatch(buf, batchable, out);
    },
    /** As `blobIds`. @param {string} rev @param {string[]} relPaths @returns {Promise<Map<string, string|null>>} */
    async blobIds(rev, relPaths) {
      const out = new Map();
      const batchable = batchablePaths(relPaths);
      for (const p of relPaths) if (!batchable.includes(p)) out.set(p, await async.revParse(`${rev}:${p}`));
      if (!batchable.length) return out;
      let text;
      try { text = await run(['cat-file', '--batch-check'], { input: batchable.map((p) => `${rev}:${p}\n`).join('') }); }
      catch { for (const p of batchable) out.set(p, await async.revParse(`${rev}:${p}`)); return out; }
      return parseCatFileCheck(text, batchable, out);
    },
  };
  return {
    async,
    raw: git,
    rawAsync,
    tryRaw(args) { try { return git(args, { quiet: true }); } catch { return null; } },
    revParse(ref) { try { return git(['rev-parse', ref], { quiet: true }).trim(); } catch { return null; } },
    mergeBase(a, b) { try { return git(['merge-base', a, b], { quiet: true }).trim(); } catch { return null; } },
    show(rev, relPath) { try { return git(['show', `${rev}:${relPath}`], { quiet: true }); } catch { return null; } },
    // Many blobs from ONE process instead of a `git show` per file. Returns
    // Map(relPath -> text | null). A path git's batch protocol cannot carry (a newline
    // in it) falls back to `show`.
    showMany(rev, relPaths) {
      const out = new Map();
      const batchable = batchablePaths(relPaths);
      for (const p of relPaths) if (!batchable.includes(p)) out.set(p, this.show(rev, p));
      if (!batchable.length) return out;
      let buf;
      try {
        buf = execFileSync('git', ['cat-file', '--batch'], {
          cwd: repo, env: envFor(), maxBuffer: 1 << 30, input: batchable.map((p) => `${rev}:${p}\n`).join(''),
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch {
        for (const p of batchable) out.set(p, this.show(rev, p));
        return out;
      }
      return parseCatFileBatch(buf, batchable, out);
    },
    // Map(relPath -> blob id | null) without reading contents, in one process: a row for a
    // lockfile needs its identity, not its text.
    blobIds(rev, relPaths) {
      const out = new Map();
      const batchable = batchablePaths(relPaths);
      const one = (p) => this.revParse(`${rev}:${p}`);
      for (const p of relPaths) if (!batchable.includes(p)) out.set(p, one(p));
      if (!batchable.length) return out;
      let text;
      try {
        text = execFileSync('git', ['cat-file', '--batch-check'], {
          cwd: repo, env: envFor(), input: batchable.map((p) => `${rev}:${p}\n`).join(''), stdio: ['pipe', 'pipe', 'ignore'],
        }).toString('utf8');
      } catch {
        for (const p of batchable) out.set(p, one(p));
        return out;
      }
      return parseCatFileCheck(text, batchable, out);
    },
    isShallow() { try { return git(['rev-parse', '--is-shallow-repository'], { quiet: true }).trim() === 'true'; } catch { return false; } },
    isDirty(pathspec) {
      return git(['status', '--porcelain', ...(pathspec ? [pathspec] : [])])
        .split('\n').filter((l) => l && !l.startsWith('??'));
    },
    /**
     * The worktree's state from one `git status`: `dirty` the tracked changes (as isDirty
     * returns them), `untracked` the untracked, not-ignored files one by one (as
     * `ls-files --others --exclude-standard` lists them). Throws as isDirty does.
     * @returns {{ dirty: string[], untracked: string[] }}
     */
    worktreeStatus() {
      return parseWorktreeStatus(git(WORKTREE_STATUS_ARGS));
    },
    currentBranch() { return git(['rev-parse', '--abbrev-ref', 'HEAD']).trim(); },
  };
}

// The stale-local-base bug: `main` 6 commits behind `origin/main` turned a 37-file
// PR into a 130-file diff. Always prefer the fetched remote ref.
// `origin/<name>` is the right base for a BRANCH -- the stale-local-main bug turned a
// 37-file PR into a 130-file one. It is wrong for a revision expression: `HEAD~40`
// silently became `origin/HEAD~40`, which resolves (origin/HEAD is the remote's
// default branch) and pointed 421 commits away, yielding an empty diff and a tree
// that looked like "nothing changed".
const isRevExpression = (spec) => /[~^@:]/.test(spec)
  || /^[0-9a-f]{7,40}$/i.test(spec)
  || spec === 'HEAD';

// A remote name goes to git as an argument, so one that could be read as an option (a
// leading `-`) or that holds spaces is never accepted.
const SAFE_REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const isSafeRemoteName = (name) => typeof name === 'string' && name.length <= 255 && SAFE_REMOTE_NAME.test(name);

// `git fetch origin main` on a single-branch clone updates FETCH_HEAD and nothing else,
// so origin/main stayed wherever it was and the base was silently stale. Name the
// destination explicitly. `remote` is the git remote the base lives on ('origin' unless
// the caller found the GitHub repository under another name); it goes to git as an
// argument, so a name that could be read as an option is refused.
const checkedRemote = (remote) => {
  if (!isSafeRemoteName(remote)) throw new RangeError(`not a usable git remote name: ${JSON.stringify(remote)}`);
  return remote;
};
const stripRemote = (name, remote) => (name.startsWith(`${remote}/`) ? name.slice(remote.length + 1) : name);

// The remote and branch a base name means. `<remote>/<branch>` with the default remote's
// prefix is that remote's branch. A prefix naming another remote of the repository (say
// `origin/main` while the GitHub remote is `upstream`) is kept as written: the base was
// always `origin/main` before remotes were configurable, and an explicit remote is the
// user's choice. Anything else is a branch on the default remote.
function baseOn(git, name, remote) {
  return baseOnWith(name, remote, () => git.tryRaw(['remote']));
}
async function baseOnAsync(git, name, remote) {
  const remotes = await git.async.tryRaw(['remote']);
  return baseOnWith(name, remote, () => remotes);
}
/** @param {string} name @param {string} remote @param {() => string|null} listRemotes */
function baseOnWith(name, remote, listRemotes) {
  if (name.startsWith(`${remote}/`)) return { remote, branch: name.slice(remote.length + 1) };
  const slash = name.indexOf('/');
  if (slash > 0) {
    const named = name.slice(0, slash);
    const remotes = isSafeRemoteName(named) ? (listRemotes() || '').split('\n').map((l) => l.trim()) : [];
    if (remotes.includes(named)) return { remote: named, branch: name.slice(slash + 1) };
  }
  return { remote, branch: name };
}
const refspecFor = (name, remote = 'origin') => {
  checkedRemote(remote);
  const branch = stripRemote(name, remote);
  return `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
};

// Async fetch of one branch into its remote-tracking ref. Never throws: returns a note.
async function fetchBranch(git, name, { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, remote = 'origin' } = {}) {
  checkedRemote(remote);
  const on = baseOn(git, name, remote);
  const tracking = `${on.remote}/${on.branch}`;
  try {
    await git.rawAsync(['fetch', '--quiet', on.remote, refspecFor(on.branch, on.remote)], { timeoutMs, env: FETCH_ENV });
    return { ok: true, note: `fetched ${tracking}` };
  } catch (e) {
    return { ok: false, note: `fetch of ${tracking} failed (${e.message}) — using cached remote ref` };
  }
}

/**
 * The branch `remote` calls its default: `<remote>/HEAD` as clone (or `git remote set-head`)
 * recorded it, or, when it is not recorded, `main` or `master` if the remote has that branch.
 * Null when none is known. A repository whose default branch is `master` (as in some older projects) is
 * then reviewed against `origin/master` without a setting.
 * @param {ReturnType<typeof makeGit>} git
 * @param {string} remote A checked remote name.
 * @returns {string|null}
 */
function remoteDefaultBranch(git, remote) {
  checkedRemote(remote);
  const prefix = `refs/remotes/${remote}/`;
  // One process for the three refs (each git start costs tens of ms on a busy machine):
  // "<refname>\t<symref target>" for each that exists.
  return defaultBranchOf(git.tryRaw(defaultBranchArgs(prefix)), prefix);
}
const defaultBranchArgs = (prefix) => ['for-each-ref', '--format=%(refname)%09%(symref)', `${prefix}HEAD`, `${prefix}main`, `${prefix}master`];
/** As `remoteDefaultBranch`, without blocking. @param {ReturnType<typeof makeGit>} git @param {string} remote @returns {Promise<string|null>} */
async function remoteDefaultBranchAsync(git, remote) {
  checkedRemote(remote);
  const prefix = `refs/remotes/${remote}/`;
  return defaultBranchOf(await git.async.tryRaw(defaultBranchArgs(prefix)), prefix);
}
/** @param {string|null} found The `for-each-ref` output. @param {string} prefix */
function defaultBranchOf(found, prefix) {
  const out = found || '';
  const refs = new Map(out.split('\n').filter(Boolean).map((l) => /** @type {[string, string]} */ (l.split('\t'))));
  const head = (refs.get(`${prefix}HEAD`) || '').trim();
  if (head.startsWith(prefix) && head.length > prefix.length) return head.slice(prefix.length);
  for (const branch of ['main', 'master']) if (refs.has(`${prefix}${branch}`)) return branch;
  return null;
}

// The base branch to use when none is given: the remote's default, else `main` (whose
// absence then gives resolveBase's own error).
const baseOrDefault = async (git, spec, remote) => spec || (await remoteDefaultBranchAsync(git, remote)) || 'main';

// resolveBase with the fetch done asynchronously, so the editor stays responsive.
async function resolveBaseAsync(git, spec, { fetch = false, allowLocal = false, timeoutMs, remote = 'origin' } = {}) {
  checkedRemote(remote);
  const notes = [];
  const base = spec && isRevExpression(spec) ? spec : await baseOrDefault(git, spec, remote);
  if (fetch && !isRevExpression(base)) notes.push((await fetchBranch(git, base, { timeoutMs, remote })).note);
  const r = await resolveBase(git, base, { fetch: false, allowLocal, remote });
  return { ...r, notes: [...notes, ...r.notes] };
}

/**
 * The base a review diffs against, from a branch name or a revision. Asynchronous: every
 * git command it runs is off the caller's thread (the extension host's, in the editor).
 * A `fetch` here waits for it; `resolveBaseAsync` fetches with a deadline first.
 * @returns {Promise<{ ref: string, sha: string, notes: string[] }>}
 */
async function resolveBase(git, spec, { fetch = false, allowLocal = false, remote: remoteName = 'origin' } = {}) {
  checkedRemote(remoteName);
  const g = git.async;
  const notes = [];
  if (spec && isRevExpression(spec)) {
    const sha = await g.revParse(spec);
    if (sha) return { ref: spec, sha, notes };
    throw failure(FAILURE_CODES.BASE_UNRESOLVED, `cannot resolve base revision '${spec}'`);
  }
  // No base given: the remote's default branch (`origin/HEAD`), not always `main`.
  const base = await baseOrDefault(git, spec, remoteName);
  const on = await baseOnAsync(git, base, remoteName);
  const name = on.remote === remoteName ? base : on.branch;
  const remote = `${on.remote}/${on.branch}`;
  if (fetch) {
    const r = await g.tryRaw(['fetch', '--quiet', on.remote, refspecFor(on.branch, on.remote)]);
    notes.push(r === null ? `fetch of ${remote} failed — using cached remote ref` : `fetched ${remote}`);
  }
  // The remote ref and the local branch of the same name, asked together.
  const [remoteSha, localSha] = await Promise.all([g.revParse(remote), g.revParse(name)]);
  if (remoteSha) {
    if (localSha && localSha !== remoteSha) {
      const behind = ((await g.tryRaw(['rev-list', '--count', `${name}..${remote}`])) || '0').trim();
      notes.push(`local ${name} is ${behind} commit(s) behind ${remote} — using ${remote}`);
    }
    return { ref: remote, sha: remoteSha, notes };
  }
  if (!allowLocal) {
    const known = await remoteDefaultBranchAsync(git, on.remote);
    const hint = known && known !== on.branch ? ` ${on.remote}'s default branch is ${known}: set impactTree.baseBranch to ${known}, or leave it empty to use the default.` : '';
    throw failure(FAILURE_CODES.BASE_UNRESOLVED, `cannot resolve ${remote}. Fetch it, or pass allowLocal to fall back to local '${name}'.${hint}`);
  }
  const sha = localSha;
  if (!sha) throw failure(FAILURE_CODES.BASE_UNRESOLVED, `cannot resolve base ref '${name}'`);
  notes.push(`WARNING: ${remote} not found — falling back to local ${name}; diff may include others' commits`);
  return { ref: name, sha, notes };
}

/**
 * A cheap fingerprint of the repository around `dir`: where the nearest `.git` is and the mtime
 * of its config. It changes on `git init`, on removing `.git`, and on `git remote add`
 * (which rewrites the config), so answers cached under it stay current. No process is started.
 * @param {string} dir
 * @returns {string}
 */
function repoStamp(dir) {
  const fs = require('fs');
  const path = require('path');
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const dotGit = path.join(d, '.git');
    let st = null;
    try { st = fs.statSync(dotGit); } catch { /* not here */ }
    if (st) {
      let gitDir = dotGit;
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (m) gitDir = path.resolve(d, m[1].trim());
        try { gitDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()); } catch { /* not a linked worktree */ }
      }
      let cfg = 0;
      try { cfg = fs.statSync(path.join(gitDir, 'config')).mtimeMs; } catch { /* no config */ }
      return `${dotGit}:${cfg}`;
    }
    if (path.dirname(d) === d) return 'none';
  }
}

module.exports = { repoStamp, makeGit, resolveBase, resolveBaseAsync, fetchBranch, remoteDefaultBranch, remoteDefaultBranchAsync, refspecFor, isSafeRemoteName, FETCH_ENV, DEFAULT_FETCH_TIMEOUT_MS };
