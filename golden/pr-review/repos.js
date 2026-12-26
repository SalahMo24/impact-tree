// @ts-check
'use strict';
// The repository of the pull request review scenarios.

const lines = (/** @type {string[]} */ ...l) => `${l.join('\n')}\n`;
const filler = (/** @type {string} */ name, /** @type {number} */ n) => Array.from({ length: n }, (_, i) => `const ${name}${i + 1} = ${i + 1};`);

const cart = (/** @type {string} */ discount, /** @type {string} */ word) => lines(
  "import { price } from './price';", 'export function total(items: number[]): number {', `  return items.reduce((a, b) => a + price(b)${discount}, 0);`, '}',
  ...filler('pad', 8), 'export function one(n: number): number {', '  return price(n);', '}', ...filler('gap', 9),
  'export function label(n: number): string {', `  return '${word}: ' + n;`, '}');

/**
 * Pull request #7. `src/cart.ts` (27 lines): `total` changes at line 3 and `label` at line 26, so
 * the diff shows lines 1-6 and 23-27; `one` (line 13) calls `price` at line 14, outside the diff.
 * `src/price.ts`: `price` changes and `twice` is added. `docs/old.md` becomes `docs/cart.md` with
 * an edit; `src/gone.ts` is deleted. `src/checkout.ts` is not part of it.
 */
const SHOP = {
  base: {
    'src/cart.ts': cart('', 'Total'),
    'src/price.ts': lines('export function price(n: number): number {', '  return n;', '}'),
    'src/checkout.ts': lines("import { total } from './cart';", 'export function checkout(items: number[]): number {', '  return total(items);', '}'),
    'src/gone.ts': lines('export function gone(): number {', '  return 1;', '}'),
    'docs/old.md': lines('# Cart', '', 'How the cart works.', 'It adds prices.', 'It has a label.'),
    'README.md': lines('# Shop'),
  },
  change: {
    'src/cart.ts': cart(' * 0.9', 'Sum'),
    'src/price.ts': lines('export function price(n: number): number {', '  return Math.round(n);', '}', 'export function twice(n: number): number {', '  return price(n) * 2;', '}'),
    'src/gone.ts': null,
    'docs/old.md': null,
    'docs/cart.md': lines('# Cart', '', 'How the cart works.', 'It adds prices.', 'It has a new label.'),
  },
};

/** SHOP with pull request #8 beside #7: it changes the same lines of `src/cart.ts`, `total` to another text and `label` to the same one. */
const TWO = { ...SHOP, second: { 'src/cart.ts': cart(' * 0.95', 'Sum'), 'README.md': lines('# The shop') } };

/** One changed file and nothing that needs attention: a review with nothing against approving. */
const DOCS = { base: { 'docs/a.md': lines('a') }, change: { 'docs/a.md': lines('b') } };

/** 202 changed files in one folder. */
const MANY = { base: { 'README.md': lines('# Shop') }, change: Object.fromEntries(Array.from({ length: 202 }, (_, i) => [`many/f${String(i).padStart(3, '0')}.md`, lines('x')])) };

/**
 * Odd texts. `m.md`: lines that move down by one (`b` was line 2 and is line 3; `z` was line 3 and is
 * changed). `a.md`: a line that is itself a code fence. `src/w.ts`: Windows line breaks.
 */
const ODD = {
  base: { 'm.md': lines('a', 'b', 'z'), 'a.md': lines('a'), 'src/w.ts': 'const a = 1;\r\nconst b = 1;\r\n' },
  change: { 'm.md': lines('new', 'a', 'b', 'y'), 'a.md': lines('```js'), 'src/w.ts': 'const a = 1;\r\nconst b = 2;\r\n' },
};

/** Texts the scenarios compare with. */
const HEAD = { cart: SHOP.change['src/cart.ts'] };

module.exports = { HEAD, SHOP, TWO, DOCS, MANY, ODD };
