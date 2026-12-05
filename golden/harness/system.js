// @ts-check
'use strict';
// The system under test: which checkout of Impact Tree the golden suite drives, and the
// environment a started process gets. The suite never requires anything under src/; it starts
// `<impl>/src/cli.js` as a process, the way an agent or a person does.
//
// IMPACT_TREE_IMPL names another checkout (a worktree with a seeded bug, a refactor or a
// rewrite: the strength gate, docs/GOLDEN_TESTS_PLAN.md). Default: this checkout.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Root of the checkout under test. */
const IMPL = path.resolve(process.env.IMPACT_TREE_IMPL || path.join(__dirname, '..', '..'));
/** The command-line entry point. */
const CLI = path.join(IMPL, 'src', 'cli.js');

/**
 * Secrets the harness puts in every child's environment; no output may contain them
 * (rule 12: the leak scan runs on every row).
 */
const SECRETS = Object.freeze({
  GITHUB_TOKEN: 'ghp_goldenCanary0000000000000000000000000',
  GH_TOKEN: 'gho_goldenCanary1111111111111111111111111',
});

/** Variables of the developer's shell that would change what the system does; never passed on. */
const DROPPED = ['WORKSPACE_FOLDER_PATHS', 'IMPACT_TREE_MCP_SUPERVISED', 'IMPACT_TREE_TARGET_REPO', 'NODE_OPTIONS',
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

/** The TypeScript package of the checkout under test, linked into fixture repositories as a real install would be. */
const TYPESCRIPT_PACKAGE = path.join(IMPL, 'node_modules', 'typescript');

module.exports = { IMPL, CLI, SECRETS, childEnv, privateTmp, TYPESCRIPT_PACKAGE };
