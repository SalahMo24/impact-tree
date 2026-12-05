'use strict';
// Lint and type checking share one enrolment list: a file is enrolled by putting
// `// @ts-check` on its first line. tsc (jsconfig.json, checkJs off) checks only files
// that carry it, and this config lints exactly the same files. Nothing else to edit.
const fs = require('fs');
const path = require('path');
const js = require('@eslint/js');
const globals = require('globals');

const ENROL_MARKER = '// @ts-check';

/**
 * Lists the JavaScript files under a directory, split by enrolment.
 * @param {string} dir Directory to scan recursively, relative to the project root.
 * @returns {{ enrolled: string[], other: string[] }} Forward-slash paths relative to the
 *   project root; `enrolled` files carry the marker on their first line.
 */
function scan(dir) {
  const result = { enrolled: [], other: [] };
  for (const entry of fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      const nested = scan(rel);
      result.enrolled.push(...nested.enrolled);
      result.other.push(...nested.other);
    } else if (entry.name.endsWith('.js')) {
      const firstLine = fs.readFileSync(path.join(__dirname, rel), 'utf8').split('\n', 1)[0].trim();
      (firstLine === ENROL_MARKER ? result.enrolled : result.other).push(rel);
    }
  }
  return result;
}

const { enrolled, other } = scan('src');
const golden = scan('golden');

// Project rules, applied to every file in src/ whether or not it is enrolled.
const local = { rules: { 'no-wall-clock': require('./eslint-local/no-wall-clock'), 'golden-imports': require('./eslint-local/golden-imports') } };

module.exports = [
  // The wall-clock rule covers all of src/: time must come from the injected clock
  // (src/engine/clock.js, which is exempt) unless an allowlist comment says why not.
  // no-undef also covers all of src/: an identifier used where it is not declared (a local
  // of activate() read at module scope) breaks only at run time, and the stubbed tests cannot see it.
  {
    files: [...enrolled, ...other].filter((file) => file !== 'src/engine/clock.js'),
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2022, globals: globals.node },
    plugins: { local },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: { 'local/no-wall-clock': 'error', 'no-undef': 'error' },
  },
  // Every other rule covers enrolled files only.
  {
    files: enrolled,
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2022, globals: globals.node },
    rules: {
      ...js.configs.recommended.rules,
      'no-undef': 'error',
      'no-unused-vars': 'error',
      'prefer-const': 'error',
    },
  },
  // The golden suite: black box, so it imports nothing of the system (eslint-local/golden-imports.js).
  // Every file in golden/ is covered, enrolled or not.
  {
    files: [...golden.enrolled, ...golden.other],
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2022, globals: globals.node },
    plugins: { local },
    rules: {
      ...js.configs.recommended.rules,
      'local/golden-imports': 'error',
      'no-unused-vars': 'error',
      'prefer-const': 'error',
    },
  },
  // Development tools (not shipped): the UI driver, whose page callbacks run in the editor's
  // window, and the setup and check commands.
  {
    files: ['scripts/drive.js', 'scripts/setup.js', 'scripts/check.js', 'scripts/check-baseline.js', 'scripts/pr-link.js', 'scripts/local-notes.js', 'scripts/check-public.js', 'scripts/agent-guard.js'],
    languageOptions: { sourceType: 'commonjs', ecmaVersion: 2022, globals: { ...globals.node, ...globals.browser } },
    rules: {
      ...js.configs.recommended.rules,
      'no-unused-vars': 'error',
      'prefer-const': 'error',
    },
  },
];
