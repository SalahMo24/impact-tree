// @ts-check
'use strict';
// C# through the MCP server, headless (SPEC.md R-MCP-60 to R-MCP-66): the fixture
// repository and its rows. Row format: ../scenarios.js; helpers: ./rows.js.

const { unordered, someItem, ABSENT } = require('../../harness/expect');
const { lineOf } = require('../repos');
const { row, kindsRow, caller, callersAre, locIn } = require('./rows');

const CS_S = 'src/Shop/';
const CS_SVC_BASE = `namespace Shop;

public partial class PriceService
{
    public PriceService() : this(1) { }

    public PriceService(int scale) { }

    public decimal Total(decimal price, int qty)
    {
        return price * qty;
    }

    public decimal Total(decimal price, int qty, decimal tax = 1m)
    {
        return price * qty * tax;
    }

    public decimal Fee(decimal t, decimal floor = 1m) => t + floor;

    public void Fill(ref int x) { }

    public void Pack(params int[] xs) { }

    public void Round(int x) { }

    public void Round(int? x) { }

    internal void Audit() { }

    public void Lock() { }

    public static void Reset() { }

    public virtual void Log() { }

    protected void Guard() { }

    public int Size => 1;

    public void Gone() { }
}
`;
const CS_SVC_HEAD = CS_SVC_BASE
  .replace('return price * qty;', 'return price * qty * 1m;')
  .replace('decimal floor = 1m) => t + floor;', 'decimal floor = 2m) => t + floor;')
  .replace('Fill(ref int x)', 'Fill(out int x)')
  .replace('Pack(params int[] xs) { }', 'Pack(int[] xs) { }')
  .replace('public void Round(int? x) { }', 'public void Round(int? x) { _ = x; }')
  .replace('internal void Audit()', 'public void Audit()')
  .replace('public void Lock()', 'private void Lock()')
  .replace('public static void Reset()', 'public void Reset()')
  .replace('public virtual void Log() { }', 'public void Log() { }')
  .replace('protected void Guard()', 'private protected void Guard()')
  .replace('    public void Gone() { }\n', '    public void Fresh(int a, int b = 0) { }\n');
const CS_PARTIAL = `namespace Shop;

public partial class PriceService
{
    public decimal Quote(decimal p) => Total(p, 1);
}
`;
const CS_EXT = `namespace Shop;

public static class PriceExtensions
{
    public static decimal Doubled(this decimal d) => d * 2;
}
`;
const CS_IFACE = `namespace Shop;

public interface IPricing
{
    decimal Quote(decimal p);
}

public class Basket : IPricing
{
    public decimal Quote(decimal p) => p;
}

public class Explicit : IPricing
{
    decimal IPricing.Quote(decimal p) => p;
}
`;
const CS_CTRL = `using Microsoft.AspNetCore.Mvc;
using static Shop.PriceService;

namespace Shop;

[ApiController]
[Route("api/orders")]
public class OrdersController(PriceService injected) : ControllerBase
{
    private readonly PriceService _prices = new PriceService();
    private PriceService Prices { get; } = new PriceService();

    [HttpPost]
    public decimal Create(decimal p, IPricing pricing, object o)
    {
        PriceService local = new();
        var t = _prices.Total(p, 2) + local.Total(p, 2, 1m);
        ((PriceService)o).Lock();
        (o as PriceService)?.Audit();
        Prices.Fee(1m);
        injected.Pack(new int[0]);
        Reset();
        System.Func<decimal, decimal, decimal> f = _prices.Fee;
        var n = _prices.Size;
        pricing.Quote(p);
        _prices.Round(1);
#if LEGACY
        _prices.Log();
#endif
        return t + p.Doubled();
    }

    [NonAction]
    public void Ping() => _prices.Audit();
}
`;
const CS_OTHER = `namespace Other;

public class PriceService
{
    public decimal Total(decimal price, int qty) => 0;

    public static void Use() => new PriceService().Total(1, 2);
}
`;
const CS_PROGRAM = `using Shop;

var s = new PriceService();
s.Total(1m, 2);
`;
const CS_TEST = `using Xunit;

namespace Shop.Tests;

public class PriceTests
{
    [Fact]
    public void Totals()
    {
        var s = new Shop.PriceService();
        Assert.Equal(6m, s.Total(2m, 3));
    }
}
`;
const CS_GEN = `namespace Shop;

public partial class PriceService
{
    public void Generated() { Lock(); }
}
`;

/** C#: a web project with a controller, a partial class, an interface, an extension method, a top-level program, a test project, generated and build-output files. */
const CS = {
  base: {
    [`${CS_S}Shop.csproj`]: '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>\n', [`${CS_S}PriceService.cs`]: CS_SVC_BASE,
    [`${CS_S}PriceService.Partial.cs`]: CS_PARTIAL, [`${CS_S}PriceExtensions.cs`]: CS_EXT, [`${CS_S}Pricing.cs`]: CS_IFACE,
    [`${CS_S}OrdersController.cs`]: CS_CTRL, 'src/Other/Other.cs': CS_OTHER, 'src/Tool/Program.cs': CS_PROGRAM,
    'src/Tool/Tool.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
    'tests/Shop.Tests/Shop.Tests.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n', 'tests/Shop.Tests/PriceTests.cs': CS_TEST,
    [`${CS_S}PriceService.g.cs`]: CS_GEN, [`${CS_S}Form.Designer.cs`]: CS_GEN.replace('Generated', 'Designed'),
    [`${CS_S}obj/Debug/Temp.cs`]: CS_GEN.replace('Generated', 'Built'),
  },
  change: {
    [`${CS_S}PriceService.cs`]: CS_SVC_HEAD, [`${CS_S}PriceService.g.cs`]: CS_GEN.replace('Lock();', 'Lock(); Lock();'),
    [`${CS_S}Form.Designer.cs`]: CS_GEN.replace('Generated', 'Designed').replace('Lock();', 'Lock(); Lock();'),
    [`${CS_S}obj/Debug/Temp.cs`]: CS_GEN.replace('Generated', 'Built').replace('Lock();', 'Lock(); Lock();'),
    [`${CS_S}Pricing.cs`]: CS_IFACE.replace('=> p;\n}\n\npublic class Explicit', '=> p + 0;\n}\n\npublic class Explicit'),
  },
  typescript: false,
};

const cs = locIn(CS);
const CSV = 'src/Shop/PriceService.cs';
const CC = 'src/Shop/OrdersController.cs';
const CREATE = 'OrdersController.Create(decimal, IPricing, object)';

/** @type {import('../scenarios').Row[]} */
const rows = [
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

module.exports = { repo: CS, session: 'csShop', rows };
