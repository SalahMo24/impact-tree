// @ts-check
'use strict';
// Helpers for the language rows (go.js, python.js, java.js, csharp.js): locations by text,
// callers, and the row shapes. `when: { kinds: true }` reads list_cards and checks the change
// kinds by function label (`ABSENT`: not listed as a change).

const { unordered } = require('../../harness/expect');
const { lineOf } = require('../repos');

/**
 * A location at the head: the first line of `file` containing `needle`, moved by `offset` lines.
 * @param {import('../../harness/repo').RepoSpec} repo
 * @returns {(file: string, needle: string, name: string, offset?: number) => { file: string, line: number, name: string }}
 */
const locIn = (repo) => (file, needle, name, offset = 0) => ({ file, line: lineOf(/** @type {string} */ (repo.change[file] ?? repo.base[file]), needle) + offset, name });

/** A caller: its label, file and call lines; `test` only when it is a test. */
const caller = (/** @type {string} */ label, /** @type {string} */ file, /** @type {number[]} */ callSiteLines, test = false) => ({ label, file, callSiteLines, test });
/** callers_of answer: the callers in any order and the closed codes of its reasons. */
const callersAre = (/** @type {any[]} */ callers, /** @type {string[]} */ codes) => ({ data: { complete: false, callers: unordered(callers), reasonCodes: unordered(codes) } });

/**
 * @param {string} id @param {string} name @param {string} requirement @param {string} session
 * @param {string} tool @param {any} args @param {any} then
 * @returns {import('../scenarios').Row}
 */
const row = (id, name, requirement, session, tool, args, then) => ({ id, name, requirement, session, when: { tool, args }, then });
/** @returns {import('../scenarios').Row} */
const kindsRow = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ session, /** @type {any} */ kinds) => ({ id, name, requirement: 'R-MCP-64', session, when: { kinds: true }, then: { data: kinds } });
const SYN = ['syntax-only', 'syntax-only-index'];

module.exports = { locIn, caller, callersAre, row, kindsRow, SYN };
