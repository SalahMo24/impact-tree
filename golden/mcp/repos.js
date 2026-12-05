// @ts-check
'use strict';
// The repositories the MCP scenarios analyse, as literals. Each names what it is built to show.

/** @param {unknown} v */
const J = (v) => `${JSON.stringify(v, null, 2)}\n`;

const TSCONFIG = J({ compilerOptions: { target: 'es2020', module: 'commonjs', strict: true, types: [], skipLibCheck: true }, include: ['src'] });

const QUOTE_BASE = `export type LineItem = { sku: string; unitPrice: number; quantity: number };
export type Quote = { currency: string; total: number };

export function legacyRounding(n: number): number {
  return Math.round(n * 100) / 100;
}

export function quoteFor(items: LineItem[], currency: string): Quote {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return { currency, total: legacyRounding(subtotal) };
}

export function unchangedHelper(n: number): number {
  return n + 1;
}
`;

const QUOTE_HEAD = `import { roundMoney } from './rounding';

export type LineItem = { sku: string; unitPrice: number; quantity: number };
export type Quote = { currency: string; total: number };
export type QuoteOptions = { rounding?: 'half-up' | 'bankers' };

export function quoteFor(items: LineItem[], currency: string, options: QuoteOptions = {}): Quote {
  const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  return { currency, total: roundMoney(subtotal, options.rounding) };
}

export function unchangedHelper(n: number): number {
  return n + 1;
}
`;

const ROUNDING_HEAD = `export function roundMoney(n: number, mode: 'half-up' | 'bankers' = 'half-up'): number {
  const cents = n * 100;
  if (mode === 'bankers' && cents - Math.floor(cents) === 0.5) {
    return (Math.floor(cents) % 2 === 0 ? Math.floor(cents) : Math.floor(cents) + 1) / 100;
  }
  return Math.round(cents) / 100;
}
`;

const CHECKOUT_BASE = `import { quoteFor, LineItem } from '../pricing/quote';
import { unchangedHelper } from '../pricing/quote';

export function createOrder(items: LineItem[]): number {
  const quote = quoteFor(items, 'USD');
  return unchangedHelper(quote.total);
}
`;

const CHECKOUT_HEAD = `import { quoteFor, LineItem } from '../pricing/quote';
import { unchangedHelper } from '../pricing/quote';

export function createOrder(items: LineItem[]): number {
  const quote = quoteFor(items, 'USD', { rounding: 'bankers' });
  return unchangedHelper(quote.total);
}
`;

const INVOICE = `import { quoteFor, LineItem } from '../pricing/quote';

export function buildInvoice(items: LineItem[], currency: string): number {
  return quoteFor(items, currency).total;
}
`;

const SERVER = `import { createOrder } from './orders/checkout';

declare const app: { post(path: string, handler: (req: any, res: any) => void): void };

app.post('/orders', (req, res) => {
  res.json({ total: createOrder(req.body.items) });
});
`;

const QUOTE_TEST = `import { quoteFor } from '../pricing/quote';

export function sumsTheBasket(): void {
  const quote = quoteFor([{ sku: 'a', unitPrice: 2, quantity: 3 }], 'EUR');
  if (quote.total !== 6) throw new Error(String(quote.total));
}
`;

const FORMAT_BASE = `export function formatPrice(amount: number, currency: string): string {
  return currency + ' ' + amount.toFixed(2);
}
`;
const FORMAT_HEAD = `export function formatPrice(amount: number, currency: string): string {
  return amount.toFixed(2) + ' ' + currency;
}
`;
const LABEL_BASE = `import { formatPrice } from './format';

export function priceLabel(amount: number, currency: string): string {
  const shown = formatPrice(amount, currency);
  return 'Price: ' + shown;
}
`;
const LABEL_HEAD = `import { formatPrice } from './format';

export function priceLabel(amount: number, currency: string): string {
  const shown = formatPrice(amount, currency);
  return 'Total: ' + shown;
}
`;

/** Lines of src/big.ts: 450 lines, 200 of them with NEEDLE_A and 201 with NEEDLE_B. */
const BIG = Array.from({ length: 450 }, (_, i) => {
  const n = i + 1;
  const tags = [n <= 200 ? 'NEEDLE_A' : '', n <= 201 ? 'NEEDLE_B' : ''].filter(Boolean).join(' ');
  return `// line ${n} ${tags}`.trimEnd();
}).join('\n') + '\n';

/**
 * The shop: a pricing change with one caller updated at the call (createOrder), one not
 * (buildInvoice), a test caller, a new function (roundMoney), a deleted one (legacyRounding),
 * a caller changed elsewhere in its body (priceLabel), an HTTP route reaching createOrder, an
 * unchanged function with callers (unchangedHelper), a 450-line file for the read limits, and
 * a declaration file, a text file no language claims, and a function only passed as a value
 * (onShipped, registered as a handler).
 */
const SHOP = {
  base: {
    'tsconfig.json': TSCONFIG,
    'README.md': '# Shop\n',
    'notes.txt': 'quoteFor is described here\n',
    'src/pricing/quote.ts': QUOTE_BASE,
    'src/orders/checkout.ts': CHECKOUT_BASE,
    'src/orders/invoice.ts': INVOICE,
    'src/server.ts': SERVER,
    'src/__tests__/quote.test.ts': QUOTE_TEST,
    'src/web/format.ts': FORMAT_BASE,
    'src/web/label.ts': LABEL_BASE,
    'src/types/env.d.ts': 'export declare function envName(): string;\n',
    'src/big.ts': BIG,
    'src/events.ts': "declare const bus: { on(name: string, handler: () => void): void };\nexport function onShipped(): void {}\nbus.on('shipped', onShipped);\n",
  },
  change: {
    'README.md': '# Shop\n\nQuotes take a rounding mode.\n',
    'src/pricing/quote.ts': QUOTE_HEAD,
    'src/pricing/rounding.ts': ROUNDING_HEAD,
    'src/orders/checkout.ts': CHECKOUT_HEAD,
    'src/web/format.ts': FORMAT_HEAD,
    'src/web/label.ts': LABEL_HEAD,
  },
};

/** The shop with an uncommitted edit of buildInvoice (it passes options too). */
const SHOP_DIRTY = {
  ...SHOP,
  uncommitted: { 'src/orders/invoice.ts': INVOICE.replace('quoteFor(items, currency)', 'quoteFor(items, currency, {})') },
};

/** 210 files with long paths (each ~230 characters), so a page of 200 paths exceeds the answer cap. */
const LONG_DIR = 'docs/' + 'a-rather-long-folder-name-used-to-make-paths-long/'.repeat(4);
const MANY_FILES = {
  base: Object.fromEntries(Array.from({ length: 210 }, (_, i) => [`${LONG_DIR}file-${String(i).padStart(3, '0')}.txt`, `${i}\n`])),
  change: { [`${LONG_DIR}file-000.txt`]: 'changed\n' },
  typescript: false,
};

/**
 * A Python package read by the syntax-only index: `ship` changes; `on_done` is only passed as a
 * callback (`register(on_done)`), so its callers cannot be followed.
 */
const PY_JOBS = {
  base: {
    'pkg/__init__.py': '',
    'pkg/jobs.py': 'def ship(order):\n    return order\n\n\ndef on_done(result):\n    return result\n',
    'pkg/app.py': 'from pkg.jobs import ship, on_done\n\n\ndef register(handler):\n    return handler\n\n\ndef main():\n    register(on_done)\n    return ship({})\n',
  },
  change: { 'pkg/jobs.py': 'def ship(order, express=False):\n    return order\n\n\ndef on_done(result):\n    return result\n' },
  typescript: false,
};

/** Five files, for paging by hand. */
const FIVE_FILES = {
  base: { 'a.txt': '1\n', 'b.txt': '2\n', 'c.txt': '3\n', 'd.txt': '4\n', 'e.txt': '5\n' },
  change: { 'a.txt': 'changed\n' },
  typescript: false,
};

/**
 * 1-based line of the first line containing `needle` in a file's text.
 * @param {string} text @param {string} needle
 */
function lineOf(text, needle) {
  const i = text.split('\n').findIndex((l) => l.includes(needle));
  if (i === -1) throw new Error(`fixture: ${needle} not found`);
  return i + 1;
}

const HEAD = {
  quote: QUOTE_HEAD, rounding: ROUNDING_HEAD, checkout: CHECKOUT_HEAD, invoice: INVOICE, server: SERVER,
  test: QUOTE_TEST, format: FORMAT_HEAD, label: LABEL_HEAD,
};
const BASE_TEXT = { quote: QUOTE_BASE };

module.exports = { SHOP, SHOP_DIRTY, MANY_FILES, FIVE_FILES, PY_JOBS, HEAD, BASE_TEXT, BIG, LONG_DIR, lineOf };
