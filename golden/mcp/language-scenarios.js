// @ts-check
'use strict';
// Golden scenarios of the MCP server on Go, Python, Java and C# repositories (SPEC.md, R-MCP-60
// to R-MCP-66), headless: each language is read by its syntax-only index. Same row format as
// scenarios.js; `when: { kinds: true }` reads list_cards and checks the change kinds by
// function label (`ABSENT`: not listed as a change).

const { unordered, someItem, ABSENT } = require('../harness/expect');
const { lineOf } = require('./repos');
const { GO, PY, JAVA, CS } = require('./language-repos');

const ARGS = ['--repo', '{repo}', '--base', 'main', '--allow-local-base'];
/** @type {Record<string, import('./scenarios').Session>} */
const LANGUAGE_SESSIONS = {
  goShop: { repo: GO, args: ARGS },
  pyShop: { repo: PY, args: ARGS },
  javaShop: { repo: JAVA, args: ARGS },
  csShop: { repo: CS, args: ARGS },
};

/**
 * A location at the head: the first line of `file` containing `needle`, moved by `offset` lines.
 * @param {import('../harness/repo').RepoSpec} repo
 * @returns {(file: string, needle: string, name: string, offset?: number) => { file: string, line: number, name: string }}
 */
const locIn = (repo) => (file, needle, name, offset = 0) => ({ file, line: lineOf(/** @type {string} */ (repo.change[file] ?? repo.base[file]), needle) + offset, name });
const go = locIn(GO);
const py = locIn(PY);
const java = locIn(JAVA);
const cs = locIn(CS);

/** A caller: its label, file and call lines; `test` only when it is a test. */
const caller = (/** @type {string} */ label, /** @type {string} */ file, /** @type {number[]} */ callSiteLines, test = false) => ({ label, file, callSiteLines, test });
/** callers_of answer: the callers in any order and the closed codes of its reasons. */
const callersAre = (/** @type {any[]} */ callers, /** @type {string[]} */ codes) => ({ data: { complete: false, callers: unordered(callers), reasonCodes: unordered(codes) } });

/**
 * @param {string} id @param {string} name @param {string} requirement @param {string} session
 * @param {string} tool @param {any} args @param {any} then
 * @returns {import('./scenarios').Row}
 */
const row = (id, name, requirement, session, tool, args, then) => ({ id, name, requirement, session, when: { tool, args }, then });
/** @returns {import('./scenarios').Row} */
const kindsRow = (/** @type {string} */ id, /** @type {string} */ name, /** @type {string} */ session, /** @type {any} */ kinds) => ({ id, name, requirement: 'R-MCP-64', session, when: { kinds: true }, then: { data: kinds } });

const SYN = ['syntax-only', 'syntax-only-index'];
const GP = 'pricing/price.go';
const GO_ORDERS = 'orders/orders.go';
const PM = 'shop/models.py';
const PS = 'shop/service.py';
const JS = 'src/main/java/shop/PriceService.java';
const JO = 'src/main/java/shop/Orders.java';
const CSV = 'src/Shop/PriceService.cs';
const CC = 'src/Shop/OrdersController.cs';
const CREATE = 'OrdersController.Create(decimal, IPricing, object)';

/** @type {import('./scenarios').Row[]} */
const languageScenarios = [
  // ---- Go
  row('MCP-100', 'Go: callers through an aliased import, an external test package and a generated file; a shadowing local, a string, a comment, testdata and vendor are not callers', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func Total', 'Total'),
    callersAre([caller('Create', GO_ORDERS, [10]), caller('FromProto', 'pricing/price.pb.go', [3]), caller('TestTotal', 'pricing/price_test.go', [10], true)], SYN)),
  row('MCP-101', 'Go: a method on a constructor result is a caller; the same call on an untyped receiver is counted, not listed', 'R-MCP-61', 'goShop',
    'callers_of', go(GP, 'func (c Cart) Add', 'Add'), callersAre([caller('Create', GO_ORDERS, [13])], [...SYN, 'unresolved-receivers'])),
  row('MCP-102', 'Go: a method promoted from an embedded struct is called through the outer type', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func (b Base) Reset', 'Reset'), callersAre([caller('Create', GO_ORDERS, [14])], SYN)),
  row('MCP-103', 'Go: a pointer-receiver method called on a declared variable', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func (c *Cart) Flip', 'Flip'), callersAre([caller('Create', GO_ORDERS, [16])], SYN)),
  row('MCP-104', 'Go: a function passed as a value has no callers and says so', 'R-MCP-61', 'goShop',
    'callers_of', go(GP, 'func OnDone', 'OnDone'), callersAre([], [...SYN, 'referenced-as-value'])),
  row('MCP-105', 'Go: a call matches every build-tag variant', 'R-MCP-61', 'goShop',
    'callers_of', go('pricing/platform_linux.go', 'func platform', 'platform'), callersAre([caller('Label', 'pricing/platform_darwin.go', [7])], [...SYN, 'ambiguous-match'])),
  row('MCP-106', 'Go: a method an interface declares lists the typed call; the call through the interface is not followed', 'R-MCP-61', 'goShop',
    'callers_of', go(GO_ORDERS, 'func (s Store) Save', 'Save'), callersAre([caller('Persist', GO_ORDERS, [lineOf(GO.base[GO_ORDERS], 'st.Save()')])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-111', 'Go: a method one interface declares says dispatch is not followed even with no call through it', 'R-MCP-61', 'goShop',
    'callers_of', go(GO_ORDERS, 'func (s Store) Close', 'Close'),
    callersAre([caller('Persist', GO_ORDERS, [lineOf(GO.base[GO_ORDERS], 'st.Close()')])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-107', 'Go: find_references lists call sites only', 'R-MCP-62', 'goShop',
    'find_references', go(GP, 'func Total', 'Total'),
    { data: { referencesAreCallSitesOnly: true, complete: false, reasonCodes: unordered(['references-call-sites-only', 'syntax-only']),
      refs: unordered([{ file: GO_ORDERS, line: 10, in: 'Create' }, { file: 'pricing/price.pb.go', line: 3, in: 'FromProto' }, { file: 'pricing/price_test.go', line: 10, in: 'TestTotal' }]) } }),
  row('MCP-108', 'Go: impact paths end at func main (named by its package folder), at a developer script, at a ServeMux route, and unidentified at an uncalled function', 'R-MCP-63', 'goShop',
    'impact_paths', go(GP, 'func Total', 'Total'),
    { data: { complete: false, reasonCodes: ['syntax-only-lower-bound'], summary: { ends: { entry: 3, 'top-unidentified': 1 } }, entries: unordered([
      { type: 'main', name: 'cmd/shop', via: ['Total', 'Create', 'main'] },
      { type: 'dev-tool', name: 'scripts/seed/main.go', via: ['Total', 'Create', 'main'] },
      { type: 'http', name: 'POST /orders', via: ['Total', 'Create', 'handleOrders'] }]) } }),
  kindsRow('MCP-109', 'Go: change kinds; generated, vendored and testdata files are not changes', 'goShop', {
    Total: ['body'], Fee: ['required-param'], Scale: ['type-changed'], Cut: ['param-removed'], Join: ['type-changed'], Rename: ['body'],
    Count: ['return-changed'], Parse: ['return-changed'], '(*Cart).Flip': ['type-changed'], Fresh: ['body'], Gone: ['deleted'], NewCart: ABSENT, FromProto: ABSENT, Mocked: ABSENT }),
  { id: 'MCP-110', name: 'Go: get_change gives signatures, callers with call state and the tests that reach it', requirement: 'R-MCP-66', session: 'goShop',
    when: { tool: 'get_change', args: { id: '$change:Count' } },
    then: { data: { baseSig: '() int', headSig: '() int64', kinds: [{ id: 'return-changed' }], callers: [{ label: 'Create', callState: 'unchanged', test: false }], complete: false, reasonCodes: ['syntax-only'] } } },

  // ---- Python
  row('MCP-130', 'Python: a construction calls __init__ (directly and in a factory); cls() is not followed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def __init__', '__init__'),
    callersAre([caller('make', PM, [43]), caller('checkout', PS, [22])], [...SYN, 'implicit-calls-not-listed'])),
  row('MCP-131', 'Python: an override is called through a string annotation; calls typed as the base are not followed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'return "a cart"', 'describe', -1),
    callersAre([caller('checkout', PS, [20])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-132', 'Python: super() reaches the base method', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def reset', 'reset'), callersAre([caller('Cart.helper', PM, [35])], SYN)),
  row('MCP-133', 'Python: reading a property calls its getter', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def size(self):', 'size'), callersAre([caller('checkout', PS, [24])], SYN)),
  row('MCP-134', 'Python: assigning a property calls its setter', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def size(self, value)', 'size'), callersAre([caller('checkout', PS, [23])], SYN)),
  row('MCP-135', 'Python: self and an Optional annotation type the receiver', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def helper', 'helper'), callersAre([caller('Cart.add', PM, [32]), caller('checkout', PS, [21])], SYN)),
  row('MCP-136', 'Python: a call on a call result or an unknown name is counted, not listed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def add', 'add'), callersAre([caller('ship', PM, [47])], [...SYN, 'unresolved-receivers'])),
  row('MCP-137', 'Python: an aliased import and a module alias are callers; a local that shadows the alias is not; a test is marked', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def ship', 'ship'), callersAre([caller('checkout', PS, [25, 26]), caller('test_ship', 'tests/test_models.py', [5], true)], SYN)),
  row('MCP-138', 'Python: `from . import module` then module.f(); `from ..module import f` from a subpackage', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def weigh', 'weigh'), callersAre([caller('checkout', PS, [27]), caller('deep', 'shop/sub/deep.py', [5])], SYN)),
  row('MCP-139', 'Python: a parenthesised import; conftest.py is a test outside a tests folder too', 'R-MCP-65', 'pyShop',
    'callers_of', py(PM, 'def fee', 'fee'), callersAre([caller('checkout', PS, [31]), caller('fixture_fee', 'shop/conftest.py', [5], true)], SYN)),
  row('MCP-140', 'Python: a decorated and registered function has no callers and says so', 'R-MCP-61', 'pyShop',
    'callers_of', py(PS, 'def on_done', 'on_done'), callersAre([], [...SYN, 'referenced-as-value'])),
  row('MCP-141', 'Python: a protocol method is called by Python itself', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def __len__', '__len__'), callersAre([], [...SYN, 'implicit-calls-not-listed'])),
  row('MCP-142', 'Python: find_references lists call sites only', 'R-MCP-62', 'pyShop',
    'find_references', py(PM, 'def ship', 'ship'),
    { data: { referencesAreCallSitesOnly: true, reasonCodes: unordered(['references-call-sites-only', 'syntax-only']),
      refs: unordered([{ file: PS, line: 25, in: 'checkout' }, { file: PS, line: 26, in: 'checkout' }, { file: 'tests/test_models.py', line: 5, in: 'test_ship' }]) } }),
  row('MCP-143', 'Python: impact paths end at a Flask route; unresolved calls end unknown with their code', 'R-MCP-63', 'pyShop',
    'impact_paths', py(PM, 'def add', 'add'),
    { data: { complete: false, reasonCodes: unordered(['unresolved-receivers', 'syntax-only-lower-bound']), topPaths: unordered([
      { end: 'entry', entry: { type: 'http', name: 'POST /checkout' }, via: ['add', 'ship', 'checkout', 'handle'] },
      { end: 'unknown', codes: ['unresolved-receivers'], via: ['add'] }]) } }),
  kindsRow('MCP-144', 'Python: change kinds; a respelled annotation is no change; generated and virtualenv files are not changes', 'pyShop', {
    label: ['new-throw'], ship: ['optional-param'], weigh: ['param-removed'], charge: unordered(['type-changed', 'required-param', 'optional-param']),
    fetch: unordered(['async-changed', 'return-changed']), 'Cart.describe': ['body'], 'Cart.size': ['body'], fee: ['body'], outer: ['body'],
    fresh: ['body'], gone: ['deleted'], 'Cart.add': ABSENT, from_proto: ABSENT }),
  { id: 'MCP-145', name: 'Python: get_change gives signatures, callers with call state and the tests that reach it', requirement: 'R-MCP-66', session: 'pyShop',
    when: { tool: 'get_change', args: { id: '$change:ship' } },
    then: { data: { kinds: [{ id: 'optional-param' }], tests: { found: ['test_ship'] },
      callers: unordered([{ label: 'checkout', callState: 'unchanged' }, { label: 'test_ship', callState: 'unchanged', test: true }]) } } },

  // ---- Java
  row('MCP-160', 'Java: a no-arg constructor called from a field initialiser; subclass constructors are not listed', 'R-MCP-61', 'javaShop',
    'callers_of', java(JS, 'public PriceService() {', 'PriceService'), callersAre([caller('Orders', JO, [8])], [...SYN, 'implicit-calls-not-listed'])),
  row('MCP-161', 'Java: this(…) calls the other constructor', 'R-MCP-60', 'javaShop',
    'callers_of', java(JS, 'public PriceService(int scale)', 'PriceService'), callersAre([caller('new PriceService()', JS, [7])], SYN)),
  row('MCP-162', 'Java: overloads by argument count; a call two overloads match is listed for each; a look-alike class elsewhere is not a caller', 'R-MCP-61', 'javaShop',
    'callers_of', java(JS, 'total(double price, int qty) {', 'total'),
    callersAre([caller('Orders.create(double)', JO, [11]), caller('Orders.ambiguous(double, Object)', JO, [25])], [...SYN, 'dispatch-not-followed', 'ambiguous-match'])),
  row('MCP-163', 'Java: the three-argument overload has its own call', 'R-MCP-60', 'javaShop',
    'callers_of', java(JS, 'double tax)', 'total'), callersAre([caller('Orders.create(double)', JO, [12])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-164', 'Java: a method reference is a value use; a call in an anonymous class belongs to its enclosing method', 'R-MCP-61', 'javaShop',
    'callers_of', java(JS, 'double fee(', 'fee'), callersAre([caller('Orders.create(double)', JO, [17, 21])], [...SYN, 'referenced-as-value'])),
  row('MCP-165', 'Java: a static import is a caller', 'R-MCP-60', 'javaShop',
    'callers_of', java(JS, 'double rate()', 'rate'), callersAre([caller('Orders.create(double)', JO, [21])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-166', 'Java: a call on a declared return type is a caller', 'R-MCP-60', 'javaShop',
    'callers_of', java('src/main/java/shop/Helper.java', 'void assist', 'assist'), callersAre([caller('Orders.create(double)', JO, [14])], SYN)),
  row('MCP-173', 'Java: a varargs method called with no variadic argument; a *Tests class is a test wherever it is', 'R-MCP-60', 'javaShop',
    'callers_of', java(JS, 'String tag(', 'tag'),
    callersAre([caller('Orders.create(double)', JO, [20]), caller('TagTests.tags(PriceService)', 'src/main/java/shop/TagTests.java', [5], true)], SYN)),
  row('MCP-167', 'Java: an interface method lists its calls and says dispatch is not followed', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Pricing.java', 'double quote', 'quote'),
    callersAre([caller('Pricing.twice(double)', 'src/main/java/shop/Pricing.java', [7])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-168', 'Java: a Lombok class says its generated members are not read', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Basket.java', 'double quote', 'quote'), callersAre([], [...SYN, 'generated-not-read', 'dispatch-not-followed'])),
  row('MCP-169', 'Java: find_references lists call sites only', 'R-MCP-62', 'javaShop',
    'find_references', java(JS, 'double rate()', 'rate'),
    { data: { referencesAreCallSitesOnly: true, reasonCodes: unordered(['references-call-sites-only', 'syntax-only', 'dispatch-not-followed']), refs: [{ file: JO, line: 21, in: 'Orders.create(double)' }] } }),
  row('MCP-170', 'Java: entry points are not recognised, and the walk says so', 'R-MCP-63', 'javaShop',
    'impact_paths', java('src/main/java/shop/Helper.java', 'void assist', 'assist'),
    { data: { complete: false, entries: [], reasonCodes: unordered(['dispatch-not-followed', 'syntax-only-lower-bound', 'no-entry-rules']),
      topPaths: [{ end: 'unknown', codes: ['dispatch-not-followed'], via: ['assist', 'Orders.create(double)'] }] } }),
  kindsRow('MCP-171', 'Java: change kinds; a Javadoc-only edit and generated sources are not changes; widening access is no kind', 'javaShop', {
    'PriceService.load(String)': ['new-throw'], 'PriceService.join(String, String[])': ['type-changed'], 'PriceService.rate()': ['access-changed'],
    'PriceService.lock()': ['access-changed'], 'PriceService.count(List)': ['return-changed'], 'PriceService.fee(double)': ['body'],
    'PriceService.audit()': ['body'], 'Basket.quote(double)': ['body'], 'Pricing.twice(double)': ['body'], 'PriceService.fresh()': ['body'],
    'PriceService.gone()': ['deleted'], 'PriceService.total(double, int)': ABSENT, 'Generated.make()': ABSENT }),
  { id: 'MCP-172', name: 'Java: get_change gives signatures with the added throws clause', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{PriceService.load(String)}' } },
    then: { data: { baseSig: '(String path): void', headSig: '(String path): void throws java.io.IOException', kinds: [{ id: 'new-throw' }], callers: [] } } },

  // ---- C#
  row('MCP-190', 'C#: a constructor from a field, a top-level program, a test and target-typed new', 'R-MCP-61', 'csShop',
    'callers_of', cs(CSV, 'public PriceService() :', 'PriceService'),
    callersAre([caller('OrdersController', CC, [10, 11]), caller('Program.cs', 'src/Tool/Program.cs', [3]),
      caller('PriceTests.Totals()', 'tests/Shop.Tests/PriceTests.cs', [10], true), caller(CREATE, CC, [16])], ['implicit-calls-not-listed', 'syntax-only-index'])),
  row('MCP-191', 'C#: `: this(…)` calls the other constructor', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'public PriceService(int scale)', 'PriceService'), callersAre([caller('new PriceService()', CSV, [5])], ['syntax-only-index'])),
  row('MCP-192', 'C#: callers from a field, a partial class part, top-level statements and a test; a look-alike in another namespace is not one', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'public decimal Total(decimal price, int qty)', 'Total'),
    callersAre([caller(CREATE, CC, [17]), caller('PriceService.Quote(decimal)', 'src/Shop/PriceService.Partial.cs', [5]),
      caller('Program.cs', 'src/Tool/Program.cs', [4]), caller('PriceTests.Totals()', 'tests/Shop.Tests/PriceTests.cs', [11], true)], ['syntax-only-index'])),
  row('MCP-193', 'C#: an optional parameter widens the overload to the call with all arguments', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'decimal tax = 1m', 'Total'), callersAre([caller(CREATE, CC, [17])], ['syntax-only-index'])),
  row('MCP-194', 'C#: a call through a property; a method group is a value use', 'R-MCP-61', 'csShop',
    'callers_of', cs(CSV, 'decimal Fee(', 'Fee'), callersAre([caller(CREATE, CC, [20])], ['referenced-as-value', 'syntax-only-index'])),
  row('MCP-195', 'C#: a primary-constructor parameter types the receiver', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'void Pack(', 'Pack'), callersAre([caller(CREATE, CC, [21])], ['syntax-only-index'])),
  row('MCP-196', 'C#: a literal matching int and int? is listed for both, and says so', 'R-MCP-61', 'csShop',
    'callers_of', cs(CSV, 'void Round(int? x)', 'Round'), callersAre([caller(CREATE, CC, [26])], ['ambiguous-match', 'syntax-only-index'])),
  row('MCP-197', 'C#: an `as` cast types the receiver', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'void Audit()', 'Audit'), callersAre([caller(CREATE, CC, [19]), caller('OrdersController.Ping()', CC, [lineOf(CS.base[CC], 'void Ping')])], ['syntax-only-index'])),
  row('MCP-198', 'C#: a cast types the receiver; generated files are read for calls; build output is not', 'R-MCP-65', 'csShop',
    'callers_of', cs(CSV, 'void Lock()', 'Lock'),
    callersAre([caller(CREATE, CC, [18]), caller('PriceService.Designed()', 'src/Shop/Form.Designer.cs', [5, 5]), caller('PriceService.Generated()', 'src/Shop/PriceService.g.cs', [5, 5])], ['syntax-only-index'])),
  row('MCP-199', 'C#: using static makes a bare call a caller', 'R-MCP-60', 'csShop',
    'callers_of', cs(CSV, 'void Reset()', 'Reset'), callersAre([caller(CREATE, CC, [22])], ['syntax-only-index'])),
  row('MCP-200', 'C#: a call in an inactive #if branch is not read, and the answer says so', 'R-MCP-61', 'csShop',
    'callers_of', cs(CSV, 'void Log()', 'Log'), { data: { complete: false, callers: [], reasonCodes: someItem('files-not-indexed') } }),
  row('MCP-201', 'C#: a property read is a caller, never a complete answer', 'R-MCP-61', 'csShop',
    'callers_of', cs(CSV, 'int Size', 'Size'), callersAre([caller(CREATE, CC, [24])], ['dispatch-not-followed', 'syntax-only-index'])),
  row('MCP-202', 'C#: an extension method called on a type outside the index is not resolved', 'R-MCP-61', 'csShop',
    'callers_of', cs('src/Shop/PriceExtensions.cs', 'Doubled', 'Doubled'), callersAre([], ['unresolved-receivers', 'syntax-only-index'])),
  row('MCP-203', 'C#: an interface member lists calls through the interface', 'R-MCP-61', 'csShop',
    'callers_of', cs('src/Shop/Pricing.cs', 'decimal Quote(decimal p);', 'Quote'), callersAre([caller(CREATE, CC, [25])], ['dispatch-not-followed', 'syntax-only-index'])),
  row('MCP-204', 'C#: an implementation, explicit too, lists the interface calls as through the interface', 'R-MCP-61', 'csShop',
    'callers_of', cs('src/Shop/Pricing.cs', 'IPricing.Quote', 'Quote'),
    { data: { complete: false, callers: [{ label: CREATE, callSiteLines: [25], via: 'interface' }], reasonCodes: unordered(['dispatch-not-followed', 'syntax-only-index']) } }),
  row('MCP-205', 'C#: find_references lists call sites only', 'R-MCP-62', 'csShop',
    'find_references', cs(CSV, 'void Reset()', 'Reset'),
    { data: { referencesAreCallSitesOnly: true, reasonCodes: ['references-call-sites-only'], refs: [{ file: CC, line: 22, in: CREATE }] } }),
  row('MCP-206', 'C#: impact paths end at a controller action route and at a top-level program', 'R-MCP-63', 'csShop',
    'impact_paths', cs(CSV, 'public decimal Total(decimal price, int qty)', 'Total'),
    { data: { complete: false, reasonCodes: ['syntax-only-lower-bound'], topPaths: unordered([
      { end: 'entry', entry: { type: 'http', name: 'POST /api/orders' }, via: ['Total', CREATE] },
      { end: 'top-unidentified', topKind: 'function', via: ['Total', 'PriceService.Quote(decimal)'] },
      { end: 'top-unidentified', topKind: 'app-start', via: ['Total', 'Program.cs'] }]) } }),
  row('MCP-209', 'C#: a [NonAction] controller method is not an HTTP entry', 'R-MCP-63', 'csShop',
    'impact_paths', cs(CSV, 'void Audit()', 'Audit'),
    { data: { topPaths: unordered([
      { end: 'entry', entry: { type: 'http', name: 'POST /api/orders' }, via: ['Audit', CREATE] },
      { end: 'unknown', codes: ['dispatch-not-followed'], via: ['Audit', 'OrdersController.Ping()'] }]) } }),
  kindsRow('MCP-207', 'C#: change kinds; removing virtual and widening access are no kind; generated and build output are not changes', 'csShop', {
    'PriceService.Fee(decimal, decimal)': ['default-changed'], 'PriceService.Fill(out int)': ['type-changed'], 'PriceService.Pack(int[])': ['type-changed'],
    'PriceService.Lock()': ['access-changed'], 'PriceService.Reset()': ['access-changed'], 'PriceService.Guard()': ['access-changed'], 'PriceService.Total(decimal, int)': ['body'],
    'PriceService.Round(int?)': ['body'], 'PriceService.Audit()': ['body'], 'PriceService.Log()': ['body'], 'Basket.Quote(decimal)': ['body'],
    'PriceService.Fresh(int, int)': ['body'], 'PriceService.Gone()': ['deleted'], 'PriceService.Round(int)': ABSENT,
    'PriceService.Generated()': ABSENT, 'PriceService.Designed()': ABSENT, 'PriceService.Built()': ABSENT }),
  { id: 'MCP-208', name: 'C#: get_change gives signatures, callers with call state and the tests that reach it', requirement: 'R-MCP-66', session: 'csShop',
    when: { tool: 'get_change', args: { id: '$change{PriceService.Total(decimal, int)}' } },
    then: { data: { baseSig: '(decimal price, int qty): decimal', kinds: [{ id: 'body' }], tests: { found: ['PriceTests.Totals()'] },
      callers: someItem({ label: CREATE, callState: 'unchanged', test: false }) } } },
];

module.exports = { languageScenarios, LANGUAGE_SESSIONS };
