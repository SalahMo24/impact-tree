// @ts-check
'use strict';
// Golden scenarios of the MCP server (SPEC.md). Every row goes through the public entry point
// only: `node src/cli.js mcp` as a process, JSON-RPC over stdio, real git repositories built from
// repos.js. Rows are data; mcp.golden.test.js runs them.
//
// when:  { tool, args }        one tool call in the row's session
//        { steps: [{tool,args}…] } several calls; `then` checks the last
//        { toolsList: true }   tools/list;  { initialize: true }  the initialize result
//        { end: 'input'|'SIGTERM' }  stop the session's process
//        { exitWith: argv }    run `mcp <argv>` with closed input until it exits
// then:  { data }   the answer is not an error and has these fields (expect.js)
//        { error }  the answer is an error whose text matches (a required hint, never whole wording);
//                   with `errorCode`, its structuredContent `error.code` (SPEC.md, closed set)
//        reasonCodes in `data`: the closed codes of the reasons (SPEC.md); the text is not asserted
//        { exit }   the process exit; with `output`, a hint in what it printed
// Args may name ids by function label: '$change:quoteFor' is the change id of quoteFor,
// '$card:quoteFor' the id of the card holding it (ids are opaque, SPEC.md).

const { unordered, matches, mentions, someItem, ofType, ABSENT } = require('../harness/expect');
const { SHOP, SHOP_DIRTY, MANY_FILES, FIVE_FILES, PY_JOBS, HEAD, BIG, LONG_DIR, lineOf } = require('./repos');
const { languageScenarios, LANGUAGE_SESSIONS } = require('./language-scenarios');

const BASE_ARGS = ['--base', 'main', '--allow-local-base'];

/**
 * @typedef {object} Session
 * @property {import('../harness/repo').RepoSpec} [repo]
 * @property {string[]} args after `mcp`; `{repo}` is replaced by the repository path
 * @property {'repo'|'subfolder'|'empty'} [cwd] default: a private empty folder
 * @property {boolean} [own] a process for this row alone (it ends the process)
 */

/** @type {Record<string, Session>} */
const SESSIONS = {
  shop: { repo: SHOP, args: ['--repo', '{repo}', ...BASE_ARGS] },
  shopDirty: { repo: SHOP_DIRTY, args: ['--repo', '{repo}', ...BASE_ARGS] },
  fiveFiles: { repo: FIVE_FILES, args: ['--repo', '{repo}', ...BASE_ARGS] },
  manyFiles: { repo: MANY_FILES, args: ['--repo', '{repo}', ...BASE_ARGS] },
  pyJobs: { repo: PY_JOBS, args: ['--repo', '{repo}', ...BASE_ARGS] },
  fromSubfolder: { repo: SHOP, args: BASE_ARGS, cwd: 'subfolder' },
  noRepo: { args: BASE_ARGS, cwd: 'empty' },
  badBase: { repo: SHOP, args: ['--repo', '{repo}', '--base', 'no-such-branch'] },
  endByInput: { repo: SHOP, args: ['--repo', '{repo}', ...BASE_ARGS], own: true },
  endBySigterm: { repo: SHOP, args: ['--repo', '{repo}', ...BASE_ARGS], own: true },
  badBaseEnd: { repo: SHOP, args: ['--repo', '{repo}', '--base', 'no-such-branch'], own: true },
  ...LANGUAGE_SESSIONS,
};

const Q = 'src/pricing/quote.ts';
const at = {
  quoteFor: lineOf(HEAD.quote, 'function quoteFor'),
  unchangedHelper: lineOf(HEAD.quote, 'function unchangedHelper'),
  createOrder: lineOf(HEAD.checkout, 'function createOrder'),
  buildInvoice: lineOf(HEAD.invoice, 'function buildInvoice'),
  invoiceCall: lineOf(HEAD.invoice, 'quoteFor(items, currency)'),
  checkoutCall: lineOf(HEAD.checkout, "quoteFor(items, 'USD'"),
};
const ALL_SHOP_CHANGES = ['quoteFor', 'createOrder', 'roundMoney', 'legacyRounding', 'formatPrice', 'priceLabel'];
const shopCards = (/** @type {string[]} */ ...groups) => groups.map((g) => g.split(' ').map((l) => `$change:${l}`));
const POST_ORDERS = { type: 'http', name: 'POST /orders' };

/**
 * @typedef {object} Row
 * @property {string} id
 * @property {string} name
 * @property {string} requirement
 * @property {string} [session]
 * @property {any} when
 * @property {any} then
 */

/** @type {Row[]} */
const scenarios = [
  // ---- Process
  { id: 'MCP-001', name: '--help prints the usage and exits 0', requirement: 'R-MCP-1',
    when: { exitWith: ['--help'] }, then: { exit: { code: 0 }, output: matches(/Usage: node src\/cli\.js mcp/) } },
  { id: 'MCP-002', name: 'the lowest deadline is accepted', requirement: 'R-MCP-2',
    when: { exitWith: ['--deadline-ms', '1'] }, then: { exit: { code: 0 } } },
  { id: 'MCP-003', name: 'the highest deadline is accepted', requirement: 'R-MCP-2',
    when: { exitWith: ['--deadline-ms', '600000'] }, then: { exit: { code: 0 } } },
  { id: 'MCP-004', name: 'a deadline below the lowest is refused', requirement: 'R-MCP-2',
    when: { exitWith: ['--deadline-ms', '0'] }, then: { exit: { code: 1 }, output: matches(/--deadline-ms/) } },
  { id: 'MCP-005', name: 'a deadline above the highest is refused', requirement: 'R-MCP-2',
    when: { exitWith: ['--deadline-ms', '600001'] }, then: { exit: { code: 1 }, output: matches(/--deadline-ms/) } },
  { id: 'MCP-006', name: 'a deadline that is not an integer is refused', requirement: 'R-MCP-2',
    when: { exitWith: ['--deadline-ms', '1.5'] }, then: { exit: { code: 1 }, output: matches(/--deadline-ms/) } },
  { id: 'MCP-007', name: 'an option without its value is refused', requirement: 'R-MCP-2',
    when: { exitWith: ['--base', '--repo', '.'] }, then: { exit: { code: 1 }, output: matches(/--base/) } },
  { id: 'MCP-008', name: 'initialize names the server', requirement: 'R-MCP-3', session: 'shop',
    when: { initialize: true }, then: { data: { serverInfo: { name: 'impact-tree' } } } },
  { id: 'MCP-009', name: 'tools/list lists the fourteen tools; only the submit tools write', requirement: 'R-MCP-3', session: 'shop',
    when: { toolsList: true },
    then: { data: unordered([
      ...['list_cards', 'get_card', 'get_change', 'callers_of', 'find_references', 'impact_paths', 'validate_cards', 'check_evidence', 'get_source', 'list_files', 'search_code', 'select_repository']
        .map((name) => ({ name, annotations: { readOnlyHint: true, destructiveHint: false } })),
      ...['submit_cards', 'submit_callers'].map((name) => ({ name, annotations: { readOnlyHint: false, destructiveHint: false } })),
    ]) } },
  { id: 'MCP-010', name: 'closing the input ends the server with exit 0', requirement: 'R-MCP-4', session: 'endByInput',
    when: { steps: [{ tool: 'list_cards', args: {} }], end: 'input' }, then: { exit: { code: 0, signal: null } } },
  { id: 'MCP-011', name: 'SIGTERM ends the server with exit 0', requirement: 'R-MCP-4', session: 'endBySigterm',
    when: { steps: [{ tool: 'list_cards', args: {} }], end: 'SIGTERM' }, then: { exit: { code: 0, signal: null } } },
  { id: 'MCP-012', name: 'started in a subfolder, the server analyses the repository it is in', requirement: 'R-MCP-5', session: 'fromSubfolder',
    when: { tool: 'list_cards', args: {} }, then: { data: { pr: { base: 'main', changed: 6 } } } },
  { id: 'MCP-013', name: 'started outside a repository, the tools are still listed', requirement: 'R-MCP-5', session: 'noRepo',
    when: { toolsList: true }, then: { data: { length: 14 } } },
  { id: 'MCP-014', name: 'started outside a repository, a tool call says to start inside one or select one', requirement: 'R-MCP-5', session: 'noRepo',
    when: { tool: 'list_cards', args: {} }, then: { error: matches(/git repository[\s\S]*select_repository|select_repository[\s\S]*git repository/), errorCode: 'no-repository' } },
  { id: 'MCP-015', name: 'select_repository refuses a relative path', requirement: 'R-MCP-6', session: 'noRepo',
    when: { tool: 'select_repository', args: { repo: 'some/relative/dir' } }, then: { error: matches(/absolute/), errorCode: 'bad-argument' } },
  { id: 'MCP-016', name: 'after select_repository, the tools answer for that repository', requirement: 'R-MCP-6', session: 'noRepo',
    when: { steps: [{ tool: 'select_repository', args: { repo: '{shopRepo}' } }, { tool: 'list_cards', args: {} }] },
    then: { data: { pr: { changed: 6 } } } },
  { id: 'MCP-017', name: 'a base that does not exist fails list_cards, naming the base', requirement: 'R-MCP-7', session: 'badBase',
    when: { tool: 'list_cards', args: {} }, then: { error: matches(/no-such-branch/), errorCode: 'analysis-failed' } },
  { id: 'MCP-018', name: 'a base that does not exist fails the next tool call too', requirement: 'R-MCP-7', session: 'badBase',
    when: { tool: 'get_source', args: { file: 'README.md' } }, then: { error: matches(/no-such-branch/), errorCode: 'analysis-failed' } },
  { id: 'MCP-019', name: 'after a failed analysis the server still exits 0 when its input closes', requirement: 'R-MCP-7', session: 'badBaseEnd',
    when: { steps: [{ tool: 'list_cards', args: {} }], end: 'input' }, then: { exit: { code: 0, signal: null } } },

  // ---- Facts about the pull request
  { id: 'MCP-020', name: 'list_cards names the base, counts the changed functions and has no editor', requirement: 'R-MCP-10', session: 'shop',
    when: { tool: 'list_cards', args: {} },
    then: { data: { pr: { base: 'main', changed: 6, cards: 2 }, review: { head: ofType('string'), base: ofType('string'), matchesEditor: null }, total: 2 } } },
  { id: 'MCP-021', name: 'validate_cards: a set with every change once is ok', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: shopCards('quoteFor createOrder roundMoney legacyRounding', 'formatPrice priceLabel').map((members, i) => ({ title: `t${i}`, members })) } } },
    then: { data: { ok: true, errors: [] } } },
  { id: 'MCP-022', name: 'changes that call each other share a card, unrelated ones do not; each member has its change kinds', requirement: 'R-MCP-10', session: 'shop',
    when: { tool: 'list_cards', args: { detail: true } },
    then: { data: { cards: unordered([
      { memberList: unordered([
        { label: 'quoteFor', file: Q, kinds: ['optional-param'], added: ABSENT },
        { label: 'createOrder', file: 'src/orders/checkout.ts', kinds: ['body'] },
        { label: 'roundMoney', file: 'src/pricing/rounding.ts', added: true },
        { label: 'legacyRounding', file: Q, kinds: ['deleted'] },
      ]), entryPoints: [POST_ORDERS] },
      { memberList: unordered([
        { label: 'formatPrice', file: 'src/web/format.ts', kinds: ['body'] },
        { label: 'priceLabel', file: 'src/web/label.ts', kinds: ['body'] },
      ]), entryPoints: [] },
    ]) } } },
  { id: 'MCP-023', name: 'get_change: signatures, callers with their call-site state, tests', requirement: 'R-MCP-12', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:quoteFor' } },
    then: { data: {
      baseSig: '(items: LineItem[], currency: string) => Quote',
      headSig: '(items: LineItem[], currency: string, options?: QuoteOptions) => Quote',
      callers: unordered([
        { label: 'createOrder', file: 'src/orders/checkout.ts', test: false, callState: 'updated-at-call' },
        { label: 'buildInvoice', file: 'src/orders/invoice.ts', test: false, callState: 'unchanged', callSiteLines: [at.invoiceCall] },
        { label: 'sumsTheBasket', file: 'src/__tests__/quote.test.ts', test: true },
      ]),
      tests: { state: 'covered', found: ['sumsTheBasket'] },
      complete: true,
    } } },
  { id: 'MCP-024', name: 'get_change: a caller changed, but not at the call', requirement: 'R-MCP-12', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:formatPrice' } },
    then: { data: { callers: [{ label: 'priceLabel', callState: 'changed-elsewhere' }], tests: { state: 'uncovered' }, complete: true, reasonCodes: [] } } },
  { id: 'MCP-025', name: 'get_change: a new function has no base signature', requirement: 'R-MCP-11', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:roundMoney' } },
    then: { data: { added: true, baseSig: null, callers: [{ label: 'quoteFor', callState: 'updated-at-call' }] } } },
  { id: 'MCP-026', name: 'get_change: a deleted function is incomplete with a reason', requirement: 'R-MCP-13', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:legacyRounding' } },
    then: { data: { deleted: true, complete: false, reasonCodes: ['deleted-not-searched'] } } },
  { id: 'MCP-027', name: 'impact paths reach the HTTP route through the callers', requirement: 'R-MCP-14', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:quoteFor' } },
    then: { data: { impactPaths: { entries: [{ ...POST_ORDERS, file: 'src/server.ts' }], summary: { ends: { entry: 1, 'top-unidentified': 1, budget: 0, unknown: 0 } } } } } },
  { id: 'MCP-028', name: 'a caller chain with no entry point ends top-unidentified', requirement: 'R-MCP-14', session: 'shop',
    when: { tool: 'get_change', args: { id: '$change:formatPrice' } },
    then: { data: { impactPaths: { entries: [], summary: { ends: { entry: 0, 'top-unidentified': 1 } } } } } },
  { id: 'MCP-029', name: 'uncommitted edits are analysed with the branch and said in limits', requirement: 'R-MCP-15', session: 'shopDirty',
    when: { tool: 'list_cards', args: { detail: true } },
    then: { data: { pr: { changed: 7 }, limits: someItem(matches(/uncommitted/)) } } },
  { id: 'MCP-030', name: 'get_card with an unknown id is an error naming it', requirement: 'R-MCP-16', session: 'shop',
    when: { tool: 'get_card', args: { id: 'K999' } }, then: { error: matches(/K999/), errorCode: 'unknown-id' } },
  { id: 'MCP-031', name: 'get_change with an unknown id is an error naming it', requirement: 'R-MCP-16', session: 'shop',
    when: { tool: 'get_change', args: { id: 'src/nope.ts#1' } }, then: { error: matches(/src\/nope\.ts#1/), errorCode: 'unknown-id' } },
  { id: 'MCP-032', name: 'get_card lists the card\'s members', requirement: 'R-MCP-10', session: 'shop',
    when: { tool: 'get_card', args: { id: '$card:formatPrice' } },
    then: { data: { members: unordered([{ label: 'formatPrice' }, { label: 'priceLabel' }]), total: 2 } } },

  // ---- Facts about any function
  { id: 'MCP-040', name: 'callers_of an unchanged function is complete', requirement: 'R-MCP-20', session: 'shop',
    when: { tool: 'callers_of', args: { file: Q, line: at.unchangedHelper, name: 'unchangedHelper' } },
    then: { data: { complete: true, reasonCodes: [], callers: [{ label: 'createOrder', file: 'src/orders/checkout.ts', line: at.createOrder, test: false }] } } },
  { id: 'MCP-041', name: 'find_references lists the import and the call with their text', requirement: 'R-MCP-21', session: 'shop',
    when: { tool: 'find_references', args: { file: Q, line: at.unchangedHelper, name: 'unchangedHelper' } },
    then: { data: { referencesAreCallSitesOnly: false, complete: true, refs: unordered([
      { file: 'src/orders/checkout.ts', line: 2, text: "import { unchangedHelper } from '../pricing/quote';" },
      { file: 'src/orders/checkout.ts', line: 6, text: 'return unchangedHelper(quote.total);' },
    ]) } } },
  { id: 'MCP-042', name: 'impact_paths from any function reaches its entry point', requirement: 'R-MCP-22', session: 'shop',
    when: { tool: 'impact_paths', args: { file: 'src/orders/checkout.ts', line: at.createOrder, name: 'createOrder' } },
    then: { data: { complete: true, reasonCodes: [], entries: [POST_ORDERS] } } },
  { id: 'MCP-043', name: 'a file no language claims gets no callers and a reason', requirement: 'R-MCP-23', session: 'shop',
    when: { tool: 'callers_of', args: { file: 'notes.txt', line: 1, name: 'quoteFor' } },
    then: { data: { callers: [], complete: false, reasonCodes: ['no-analysis-loaded'] } } },
  { id: 'MCP-044', name: 'a TypeScript declaration file is answered by the TypeScript analysis', requirement: 'R-MCP-23', session: 'shop',
    when: { tool: 'callers_of', args: { file: 'src/types/env.d.ts', line: 1, name: 'envName' } },
    then: { data: { callers: [], complete: true } } },
  { id: 'MCP-045', name: 'a path outside the repository is refused', requirement: 'R-MCP-24', session: 'shop',
    when: { tool: 'callers_of', args: { file: '../outside.ts', line: 1, name: 'x' } }, then: { error: matches(/repository-relative/), errorCode: 'bad-argument' } },
  { id: 'MCP-046', name: 'a file missing at the head is refused', requirement: 'R-MCP-24', session: 'shop',
    when: { tool: 'callers_of', args: { file: 'src/nope.ts', line: 1, name: 'x' } }, then: { error: matches(/src\/nope\.ts/), errorCode: 'file-not-found' } },
  { id: 'MCP-047', name: 'a line past the end of the file is refused', requirement: 'R-MCP-24', session: 'shop',
    when: { tool: 'callers_of', args: { file: Q, line: 500, name: 'quoteFor' } }, then: { error: matches(/lines/), errorCode: 'bad-argument' } },
  { id: 'MCP-048', name: 'a name that is not on the line is refused', requirement: 'R-MCP-24', session: 'shop',
    when: { tool: 'impact_paths', args: { file: Q, line: at.unchangedHelper, name: 'quoteFor' } }, then: { error: matches(/quoteFor is not on line/), errorCode: 'name-not-on-line' } },
  { id: 'MCP-049', name: 'a path that climbs out of the repository in the middle is refused', requirement: 'R-MCP-24', session: 'shop',
    when: { tool: 'callers_of', args: { file: 'src/../../outside.ts', line: 1, name: 'x' } }, then: { error: matches(/repository-relative/), errorCode: 'bad-argument' } },

  // ---- Checks and write-back without an editor
  { id: 'MCP-060', name: 'check_evidence finds the call on the line', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: at.checkoutCall, callee: 'quoteFor' } }, then: { data: { ok: true } } },
  { id: 'MCP-061', name: 'check_evidence finds the call one line away', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: at.checkoutCall + 1, callee: 'quoteFor' } }, then: { data: { ok: true } } },
  { id: 'MCP-062', name: 'check_evidence two lines away is not evidence', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: at.checkoutCall + 2, callee: 'quoteFor' } }, then: { data: { ok: false } } },
  { id: 'MCP-073', name: 'check_evidence finds the call one line below', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: at.checkoutCall - 1, callee: 'quoteFor' } }, then: { data: { ok: true } } },
  { id: 'MCP-074', name: 'check_evidence two lines above the call is not evidence', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: at.checkoutCall - 2, callee: 'quoteFor' } }, then: { data: { ok: false } } },
  { id: 'MCP-063', name: 'check_evidence refuses a callee that is not an identifier', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/invoice.ts', line: 1, callee: 'a b' } }, then: { error: matches(/callee/), errorCode: 'bad-argument' } },
  { id: 'MCP-064', name: 'validate_cards: a card with no members is an error', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: [...shopCards('quoteFor createOrder roundMoney legacyRounding formatPrice priceLabel').map((members) => ({ title: 'all', members })), { title: 'empty', members: [] }] } } },
    then: { data: { ok: false, errors: someItem(matches(/cards\[1\]/)) } } },
  { id: 'MCP-065', name: 'validate_cards: a change in no card is an error naming it', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: shopCards('quoteFor createOrder roundMoney legacyRounding formatPrice').map((members) => ({ title: 'most', members })) } } },
    then: { data: { ok: false, errors: someItem(mentions('$change:priceLabel')) } } },
  { id: 'MCP-066', name: 'validate_cards: a change in two cards is an error', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: [...shopCards('quoteFor createOrder roundMoney legacyRounding formatPrice priceLabel', 'quoteFor').map((members, i) => ({ title: `t${i}`, members }))] } } },
    then: { data: { ok: false, errors: someItem(mentions('$change:quoteFor')) } } },
  { id: 'MCP-067', name: 'validate_cards: an unknown id is an error naming it', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: [{ title: 'all', members: [...ALL_SHOP_CHANGES.map((l) => `$change:${l}`), 'src/nope.ts#5'] }] } } },
    then: { data: { ok: false, errors: someItem(matches(/src\/nope\.ts#5/)) } } },
  { id: 'MCP-068', name: 'validate_cards: an empty title is an error', requirement: 'R-MCP-31', session: 'shop',
    when: { tool: 'validate_cards', args: { answer: { cards: [{ title: '', members: ALL_SHOP_CHANGES.map((l) => `$change:${l}`) }] } } },
    then: { data: { ok: false, errors: someItem(matches(/title/)) } } },
  { id: 'MCP-069', name: 'submit_cards without an editor: checked, not stored, says why', requirement: 'R-MCP-32', session: 'shop',
    when: { tool: 'submit_cards', args: { answer: { cards: shopCards('quoteFor createOrder roundMoney legacyRounding', 'formatPrice priceLabel').map((members, i) => ({ title: `t${i}`, members })) } } },
    then: { data: { stored: false, reason: matches(/no editor/) } } },
  { id: 'MCP-070', name: 'submit_cards with an incorrect set is an error saying what to fix', requirement: 'R-MCP-32', session: 'shop',
    when: { tool: 'submit_cards', args: { answer: { cards: [{ title: 'x', members: ['$change:quoteFor'] }] } } },
    then: { error: mentions('$change:createOrder'), errorCode: 'submission-rejected' } },
  { id: 'MCP-071', name: 'submit_callers with evidence, without an editor: not stored, says why', requirement: 'R-MCP-32', session: 'shop',
    when: { tool: 'submit_callers', args: { answer: { function: '$change:quoteFor', callers: [{ file: 'src/orders/invoice.ts', line: at.invoiceCall, name: 'buildInvoice' }] } } },
    then: { data: { stored: false, reason: matches(/no editor/) } } },
  { id: 'MCP-072', name: 'submit_callers with a line that does not mention the function is an error naming it', requirement: 'R-MCP-32', session: 'shop',
    when: { tool: 'submit_callers', args: { answer: { function: '$change:quoteFor', callers: [{ file: 'src/orders/invoice.ts', line: at.invoiceCall }, { file: 'README.md', line: 1 }] } } },
    then: { error: matches(/callers\[1\]/), errorCode: 'submission-rejected' } },

  // ---- Code access
  { id: 'MCP-080', name: 'get_source reads numbered head lines', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: Q, startLine: at.quoteFor, endLine: at.quoteFor } },
    then: { data: { side: 'head', startLine: at.quoteFor, endLine: at.quoteFor, text: `${at.quoteFor}: ${HEAD.quote.split('\n')[at.quoteFor - 1]}`, more: true } } },
  { id: 'MCP-081', name: 'get_source reads the base', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: Q, side: 'base', startLine: 4, endLine: 4 } },
    then: { data: { side: 'base', text: '4: export function legacyRounding(n: number): number {' } } },
  { id: 'MCP-082', name: 'get_source stops at 400 lines and says more follow', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/big.ts' } }, then: { data: { startLine: 1, endLine: 400, more: true } } },
  { id: 'MCP-083', name: 'get_source returns exactly 400 lines when asked for 401', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/big.ts', startLine: 10, endLine: 410 } }, then: { data: { startLine: 10, endLine: 409 } } },
  { id: 'MCP-084', name: 'get_source returns all 400 lines asked for', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/big.ts', startLine: 51, endLine: 450 } },
    then: { data: { startLine: 51, endLine: 450, text: matches(/^51: \/\/ line 51[\s\S]*\n450: \/\/ line 450$/) } } },
  { id: 'MCP-085', name: 'get_source of a file missing at the base is an error', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/pricing/rounding.ts', side: 'base' } }, then: { error: matches(/rounding\.ts/), errorCode: 'file-not-found' } },
  { id: 'MCP-086', name: 'get_source with a start past the end is an error', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/big.ts', startLine: 500 } }, then: { error: matches(/lines/), errorCode: 'bad-argument' } },
  { id: 'MCP-092', name: 'get_source refuses a path that climbs out of the repository', requirement: 'R-MCP-40', session: 'shop',
    when: { tool: 'get_source', args: { file: 'src/../../etc/passwd' } }, then: { error: matches(/repository-relative/), errorCode: 'bad-argument' } },
  { id: 'MCP-087', name: 'list_files lists the head paths under a prefix, sorted', requirement: 'R-MCP-41', session: 'shop',
    when: { tool: 'list_files', args: { prefix: 'src/pricing/' } }, then: { data: { files: ['src/pricing/quote.ts', 'src/pricing/rounding.ts'], total: 2 } } },
  { id: 'MCP-088', name: 'search_code with exactly 200 matching lines is complete', requirement: 'R-MCP-42', session: 'shop',
    when: { tool: 'search_code', args: { pattern: 'NEEDLE_A' } }, then: { data: { complete: true, hits: { length: 200 }, reasonCodes: [] } } },
  { id: 'MCP-089', name: 'search_code with 201 matching lines stops at 200 and says to narrow', requirement: 'R-MCP-42', session: 'shop',
    when: { tool: 'search_code', args: { pattern: 'NEEDLE_B' } }, then: { data: { complete: false, hits: { length: 200 }, reasonCodes: ['search-capped'] } } },
  { id: 'MCP-090', name: 'search_code finds a fixed string, not a pattern', requirement: 'R-MCP-42', session: 'shop',
    when: { tool: 'search_code', args: { pattern: 'quoteFor(items, currency)' } },
    then: { data: { complete: true, hits: [{ file: 'src/orders/invoice.ts', line: at.invoiceCall }] } } },
  { id: 'MCP-091', name: 'search_code refuses a one-character pattern', requirement: 'R-MCP-42', session: 'shop',
    when: { tool: 'search_code', args: { pattern: 'q' } }, then: { error: matches(/pattern/) } },

  // ---- Paging and size
  { id: 'MCP-100', name: 'a page of two from five', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 2, page: 2 } }, then: { data: { files: ['b.txt', 'c.txt'], page: 2, pageSize: 2, total: 6, pages: 3 } } },
  { id: 'MCP-101', name: 'a page past the end is empty with the total', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 2, page: 4 } }, then: { data: { files: [], total: 6 } } },
  { id: 'MCP-102', name: 'pageSize 1 is accepted', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 1 } }, then: { data: { files: ['.gitignore'], pages: 6 } } },
  { id: 'MCP-103', name: 'pageSize 0 is refused', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 0 } }, then: { error: matches(/pageSize/) } },
  { id: 'MCP-104', name: 'pageSize 200 is accepted', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 200 } }, then: { data: { pageSize: 200, total: 6, files: { length: 6 } } } },
  { id: 'MCP-105', name: 'pageSize 201 is refused', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { pageSize: 201 } }, then: { error: matches(/pageSize/) } },
  { id: 'MCP-106', name: 'page 0 is refused', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { page: 0 } }, then: { error: matches(/page/) } },
  { id: 'MCP-107', name: 'page 100000 is accepted', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { page: 100000 } }, then: { data: { files: [], page: 100000 } } },
  { id: 'MCP-108', name: 'page 100001 is refused', requirement: 'R-MCP-50', session: 'fiveFiles',
    when: { tool: 'list_files', args: { page: 100001 } }, then: { error: matches(/page/) } },
  { id: 'MCP-109', name: 'a page too large for an answer is shrunk and says so', requirement: 'R-MCP-51', session: 'manyFiles',
    when: { tool: 'list_files', args: { prefix: LONG_DIR, pageSize: 200 } },
    then: { data: { total: 210, note: matches(/pageSize reduced/) }, textUnder: 40000 } },
  { id: 'MCP-110', name: 'an argument the schema does not name is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'list_cards', args: { colour: 'red' } }, then: { error: matches(/colour/) } },
  { id: 'MCP-111', name: 'a missing required argument is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'get_card', args: {} }, then: { error: matches(/id/) } },
  { id: 'MCP-112', name: 'line 0 is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'callers_of', args: { file: Q, line: 0, name: 'quoteFor' } }, then: { error: matches(/line/) } },
  { id: 'MCP-113', name: 'a line that is not an integer is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'callers_of', args: { file: Q, line: 1.5, name: 'quoteFor' } }, then: { error: matches(/line/) } },
  { id: 'MCP-114', name: 'a line given as text is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'callers_of', args: { file: Q, line: 'one', name: 'quoteFor' } }, then: { error: matches(/line/) } },
  { id: 'MCP-115', name: 'a side other than head or base is refused', requirement: 'R-MCP-52', session: 'shop',
    when: { tool: 'get_source', args: { file: Q, side: 'middle' } }, then: { error: matches(/side/) } },
  { id: 'MCP-116', name: 'a page size that is not an integer is refused', requirement: 'R-MCP-50', session: 'shop',
    when: { tool: 'list_cards', args: { pageSize: 1.5 } }, then: { error: matches(/pageSize/) } },
  { id: 'MCP-117', name: 'a page size given as text is refused', requirement: 'R-MCP-50', session: 'shop',
    when: { tool: 'list_cards', args: { pageSize: '5' } }, then: { error: matches(/pageSize/) } },
  { id: 'MCP-118', name: 'a tool that does not exist is an error', requirement: 'R-MCP-3', session: 'shop',
    when: { tool: 'no_such_tool', args: {} }, then: { error: ofType('string') } },
  { id: 'MCP-119', name: 'check_evidence past the end of the file is not a quiet no: incomplete', requirement: 'R-MCP-30', session: 'shop',
    when: { tool: 'check_evidence', args: { file: 'src/orders/checkout.ts', line: 90, callee: 'quoteFor' } }, then: { data: { ok: false, complete: false, reasonCodes: ['line-past-end'] } } },

  // ---- Reason codes (closed sets, SPEC.md)
  { id: 'MCP-050', name: 'callers_of a function only passed as a value: unknown, referenced-as-value', requirement: 'R-MCP-25', session: 'shop',
    when: { tool: 'callers_of', args: { file: 'src/events.ts', line: 2, name: 'onShipped' } },
    then: { data: { state: 'unknown', callers: [], complete: false, reasonCodes: ['referenced-as-value'] } } },
  { id: 'MCP-051', name: 'impact_paths of a function only passed as a value ends unknown with its code', requirement: 'R-MCP-25', session: 'shop',
    when: { tool: 'impact_paths', args: { file: 'src/events.ts', line: 2, name: 'onShipped' } },
    then: { data: { complete: false, reasonCodes: ['referenced-as-value'], topPaths: [{ end: 'unknown', codes: ['referenced-as-value'] }] } } },
  { id: 'MCP-052', name: 'find_references in TypeScript says its scope by code', requirement: 'R-MCP-25', session: 'shop',
    when: { tool: 'find_references', args: { file: 'src/events.ts', line: 2, name: 'onShipped' } },
    then: { data: { complete: true, reasonCodes: ['references-ts-programs-only'], refs: [{ file: 'src/events.ts', line: 3 }] } } },
  { id: 'MCP-053', name: 'Python callers_of a callback: syntax-only, referenced as a value', requirement: 'R-MCP-25', session: 'pyJobs',
    when: { tool: 'callers_of', args: { file: 'pkg/jobs.py', line: 5, name: 'on_done' } },
    then: { data: { callers: [], complete: false, reasonCodes: unordered(['syntax-only', 'referenced-as-value', 'syntax-only-index']) } } },
  { id: 'MCP-054', name: 'Python impact_paths of a callback: the path end keeps its code past the scope note', requirement: 'R-MCP-25', session: 'pyJobs',
    when: { tool: 'impact_paths', args: { file: 'pkg/jobs.py', line: 5, name: 'on_done' } },
    then: { data: { complete: false, reasonCodes: unordered(['referenced-as-value', 'syntax-only-lower-bound']), topPaths: [{ end: 'unknown', codes: ['referenced-as-value'] }] } } },
  ...languageScenarios,
];

module.exports = { scenarios, SESSIONS, BIG };
