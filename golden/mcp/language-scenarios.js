// @ts-check
'use strict';
// Golden scenarios of the MCP server on Go, Python, Java and C# repositories (SPEC.md, R-MCP-60
// to R-MCP-66), headless: each language is read by its syntax-only index. One file per language
// under languages/, each with its fixture repository, its session and its rows.

const LANGUAGES = [require('./languages/go'), require('./languages/python'), require('./languages/java'), require('./languages/csharp')];
const ARGS = ['--repo', '{repo}', '--base', 'main', '--allow-local-base'];

/** @type {Record<string, import('./scenarios').Session>} */
const LANGUAGE_SESSIONS = Object.fromEntries(LANGUAGES.map((l) => [l.session, { repo: l.repo, args: ARGS }]));
/** @type {import('./scenarios').Row[]} */
const languageScenarios = LANGUAGES.flatMap((l) => l.rows);

module.exports = { languageScenarios, LANGUAGE_SESSIONS };
