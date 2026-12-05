// @ts-check
'use strict';
// Comparing an answer with a row's `then`: only the fields the row names (rule 7). An object
// in `then` matches an answer that has at least those fields, each matching; an array matches
// an array of the same length, item by item in order, unless wrapped in `unordered(...)`;
// `matches(re)` matches a string by a regular expression (a required hint, never whole wording);
// `absent` requires the field to be missing. Anything else compares with ===.

const ABSENT = Symbol('absent');
const UNORDERED = Symbol('unordered');
const MATCHES = Symbol('matches');
const ANY_OF_TYPE = Symbol('type');
const SOME = Symbol('some');
/** A string key, so the runner's id placeholders inside it are resolved like any other string. */
const MENTIONS = '$mentions';

/** @param {any[]} items @returns {any} */
const unordered = (items) => ({ [UNORDERED]: items });
/** @param {RegExp} re @returns {any} */
const matches = (re) => ({ [MATCHES]: re });
/** An array with at least one item matching `item`. @param {any} item @returns {any} */
const someItem = (item) => ({ [SOME]: item });
/** A string containing each of `parts` (resolved ids included). @param {...string} parts @returns {any} */
const mentions = (...parts) => ({ [MENTIONS]: parts });
/** @param {'string'|'number'|'boolean'} t @returns {any} */
const ofType = (t) => ({ [ANY_OF_TYPE]: t });

/**
 * @param {any} actual @param {any} expected @param {string} at
 * @returns {string[]} differences, empty when it matches
 */
function diff(actual, expected, at = '$') {
  if (expected === ABSENT) return actual === undefined ? [] : [`${at}: expected absent, got ${show(actual)}`];
  if (expected && typeof expected === 'object' && MATCHES in expected) {
    return typeof actual === 'string' && expected[MATCHES].test(actual) ? [] : [`${at}: expected a string matching ${expected[MATCHES]}, got ${show(actual)}`];
  }
  if (expected && typeof expected === 'object' && MENTIONS in expected) {
    const missing = typeof actual === 'string' ? expected[MENTIONS].filter((/** @type {string} */ p) => !actual.includes(p)) : expected[MENTIONS];
    return missing.length ? [`${at}: expected a string mentioning ${show(missing)}, got ${show(actual)}`] : [];
  }
  if (expected && typeof expected === 'object' && SOME in expected) {
    if (!Array.isArray(actual)) return [`${at}: expected an array, got ${show(actual)}`];
    return actual.some((a) => diff(a, expected[SOME], at).length === 0) ? [] : [`${at}: no item matches ${show(expected[SOME])} in ${show(actual)}`];
  }
  if (expected && typeof expected === 'object' && ANY_OF_TYPE in expected) {
    return typeof actual === expected[ANY_OF_TYPE] ? [] : [`${at}: expected a ${expected[ANY_OF_TYPE]}, got ${show(actual)}`];
  }
  if (expected && typeof expected === 'object' && UNORDERED in expected) {
    const want = expected[UNORDERED];
    if (!Array.isArray(actual)) return [`${at}: expected an array, got ${show(actual)}`];
    if (actual.length !== want.length) return [`${at}: expected ${want.length} items in any order, got ${actual.length}: ${show(actual)}`];
    const left = [...actual];
    for (const w of want) {
      const i = left.findIndex((a) => diff(a, w, at).length === 0);
      if (i === -1) return [`${at}: no item matches ${show(w)} in ${show(actual)}`];
      left.splice(i, 1);
    }
    return [];
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${at}: expected an array, got ${show(actual)}`];
    if (actual.length !== expected.length) return [`${at}: expected ${expected.length} items, got ${actual.length}: ${show(actual)}`];
    return expected.flatMap((e, i) => diff(actual[i], e, `${at}[${i}]`));
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return [`${at}: expected an object, got ${show(actual)}`];
    return Object.keys(expected).flatMap((k) => diff(actual[k], expected[k], `${at}.${k}`));
  }
  return actual === expected ? [] : [`${at}: expected ${show(expected)}, got ${show(actual)}`];
}

/** @param {unknown} v */
const show = (v) => { const s = JSON.stringify(v); return s === undefined ? String(v) : s.length > 300 ? `${s.slice(0, 300)}…` : s; };

/**
 * @param {string} where
 * @param {any} actual @param {any} expected
 * @throws {Error} listing every difference
 */
function expectMatch(where, actual, expected) {
  const d = diff(actual, expected);
  if (d.length) throw new Error(`${where}:\n  ${d.join('\n  ')}`);
}

/**
 * Rule 12, on every row: no secret the harness issued appears in anything the system wrote.
 * @param {string} where @param {string} text @param {Record<string, string>} secrets
 */
function expectNoSecrets(where, text, secrets) {
  const leaked = Object.entries(secrets).filter(([, v]) => text.includes(v)).map(([k]) => k);
  if (leaked.length) throw new Error(`${where}: output contains ${leaked.join(', ')}`);
}

module.exports = { expectMatch, expectNoSecrets, unordered, matches, mentions, someItem, ofType, ABSENT };
