// @ts-check
'use strict';
// The system under test: which program the golden suite drives, and the environment a started
// process gets. The suite never requires anything under src/; it starts the program as a
// process, the way an agent or a person does, so the program may be written in any language.
//
// Default: `node src/cli.js` of this checkout. One of these names another program:
//   IMPACT_TREE_IMPL  another checkout, run as `node <checkout>/src/cli.js` (a worktree with a
//                     seeded bug, a refactor or a rewrite: the strength gate, docs/GOLDEN_TESTS_PLAN.md)
//   IMPACT_TREE_CMD   an executable file, run as `<file> mcp …`. It takes the arguments src/cli.js
//                     takes. A path, not a command line: a program that needs arguments of its own
//                     gets a wrapper script that ends in `exec`, so signals and the exit code pass through.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** This checkout, whose harness is running. */
const ROOT = path.join(__dirname, '..', '..');

/**
 * The program and the arguments that come before the caller's own.
 * @returns {{ file: string, args: string[] }} absolute paths: a row starts it in another folder
 * @throws {Error} when both variables are set, or IMPACT_TREE_CMD is not an executable file
 */
function systemCommand() {
  const { IMPACT_TREE_CMD: cmd, IMPACT_TREE_IMPL: impl } = process.env;
  if (!cmd) return { file: process.execPath, args: [path.join(path.resolve(impl || ROOT), 'src', 'cli.js')] };
  if (impl) throw new Error('set IMPACT_TREE_CMD or IMPACT_TREE_IMPL, not both');
  const file = path.resolve(cmd);
  try {
    fs.accessSync(file, fs.constants.X_OK);
  } catch { throw new Error(`IMPACT_TREE_CMD is not an executable file: ${file}`); }
  if (!fs.statSync(file).isFile()) throw new Error(`IMPACT_TREE_CMD is not an executable file: ${file}`);
  return { file, args: [] };
}

/** The checkout whose extension the window scenarios load (golden/harness/window.js). */
const IMPL = path.resolve(process.env.IMPACT_TREE_IMPL || ROOT);

/** The system under test, read once. */
const COMMAND = Object.freeze(systemCommand());

/**
 * Secrets the harness puts in every child's environment; no output may contain them
 * (rule 12: the leak scan runs on every row).
 */
const SECRETS = Object.freeze({
  GITHUB_TOKEN: 'ghp_goldenCanary0000000000000000000000000',
  GH_TOKEN: 'gho_goldenCanary1111111111111111111111111',
});

/** Variables of the developer's shell that would change what the system does; never passed on. */
const DROPPED = ['IMPACT_TREE_GITHUB_API', 'IMPACT_TREE_POSTHOG_KEY', 'IMPACT_TREE_POSTHOG_HOST', 'IMPACT_TREE_CMD', 'IMPACT_TREE_IMPL', 'WORKSPACE_FOLDER_PATHS', 'IMPACT_TREE_MCP_SUPERVISED', 'IMPACT_TREE_TARGET_REPO', 'NODE_OPTIONS',
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];

/**
 * A private temporary directory for one child: its TMPDIR, so the child sees no editor
 * window's lock files and leaves nothing in the shared temp folder.
 * @returns {string}
 */
function privateTmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'it-golden-')));
}

/**
 * @param {string} tmp the child's TMPDIR
 * @param {Record<string, string>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
function childEnv(tmp, extra = {}) {
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env };
  for (const k of DROPPED) delete env[k];
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return { ...env, ...SECRETS, TMPDIR: tmp, TMP: tmp, TEMP: tmp, ...extra };
}

/**
 * The TypeScript package linked into fixture repositories, as a real install would be: this
 * checkout's, whatever the system under test (another program has no node_modules to take it from).
 */
const TYPESCRIPT_PACKAGE = path.join(ROOT, 'node_modules', 'typescript');

module.exports = { COMMAND, IMPL, SECRETS, childEnv, privateTmp, TYPESCRIPT_PACKAGE };
