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

// Ported shapes (old syntactic-index, signature and rules tests): one file of small types, signature pairs, rule-shaped files.
const CS_LEDGER = `namespace Shop;

public class Item { public void Touch() { } }
public interface IRepo<T> { void Save(T item); }
public class Parent
{
    public Parent() { }
    public Parent(int x) { }
    protected void Chat(string m) { }
}
public class Lone : Parent { }
public class Repo : Parent, IRepo<Item>
{
    public Repo() : base(1) { }
    public static Repo Create() => new();
    public Item Get() => new();
    public void Put(string s) { }
    public void Put(Item i, bool flush = false, params string[] tags) { }
    public void Save(Item item) { }
    public void Talk() { Chat("x"); this.Chat("y"); }
}
public class Maker { public Client Build() => new(); public void Close() { } }
public class Client { public void Send() { } public void Close() { } }
public class Use
{
    public void Go()
    {
        Repo.Create().Put("f");
        Repo r = new();
        r.Get().Touch();
        r.Put(new Item(), true, "a", "b");
        new List<Repo>().ForEach(x => x.Put("h"));
        var c = new Maker().Build(); c.Send(); c.Close();
        var m = new Maker(); m.Close();
        ((IRepo<Item>)r).Save(null);
    }
}
public class Groups
{
    static void A() { } static void B() { } static void C() { } static void D() { }
    System.Action Get() { return A; }
    void Reg(System.Action handler) { }
    void Use(bool c) { Reg(handler: B); System.Action x = c ? C : null; System.Action[] z = [D]; A(); B(); C(); D(); }
}
public class Foo { public void M() { } }
public class Bar { public void M() { } }
public class Pat
{
    Bar item;
    void Plain() { item.M(); }
    void Case(object o) { switch (o) { case Foo item: item.M(); break; } }
    void Is(object o) { if (o is Foo { } item) item.M(); }
    void Var(object o) { if (o is var item) item.M(); }
    void Types(Foo a, Foo? b, global::Shop.Foo e) { a.M(); b.M(); e.M(); }
}
public class Box
{
    int _n;
    public int Count { get => _n; set => _n = value; }
    public int this[int i] => i;
    public int First() { return this[0]; }
    public void Mix(Box b) { var x = b.Count; b.Count = 3; var n = new Box { Count = 4 }; int Count = 5; var s = Count; var z = b[1]; }
}
public abstract class Base { public virtual void Step() { } public void Template() { Step(); } }
public class Leaf : Base { public override void Step() { base.Step(); } }
public class Ctl : ControllerBase { public void Act() { } }
public class Walk { void R(Base b, Leaf l, Ctl c) { b.Step(); l.Step(); c.Act(); } }
public class User { public bool IsIn(string r) => true; }
public class Home : ControllerBase { public bool Get() { return User.IsIn("a"); } }
public class Peer { void X(User u) { u.IsIn("a"); } }
public static class Probe { public static bool Check() => true; public static void Ping() { } }
public class Emails { void R() { Helpers.Shout("b"); "a".Shout(); Probe.Check(); } }
public static class Helpers { public static string Shout(this string s) => s; public static void Spin(this Foo f, int n) { } }
public class Exts { void R(Foo f) { f.Spin(1); Helpers.Spin(f, 2); } }
`;
const CS_BAD = 'namespace Shop; public class Bad { void R() { Probe.Check(); }\n#if X\n }';
const CS_IO = 'global using Shop.Io;\nnamespace Shop.Io;\npublic static class File { public static bool Exists(string p) => true; }\npublic class V { bool R() => File.Exists("y"); }\n';
const CS_IO_TOOL = 'using System.IO;\nnamespace Tool; class U { bool R() => File.Exists("x"); }\n';
/** [member, base text, head text, kinds]: headers whose change kind the old signature test pinned. */
/** @type {any[][]} */
const CS_SIGS = [
  ['Dflt(int)', 'void Dflt(int a = 1) { }', 'void Dflt(int a = 2) { }', ['default-changed']],
  ['Spaced(int)', 'void Spaced(int a = 1) { }', 'void Spaced(int a  =  1) { }', ['body']],
  ['Opt(int, CancellationToken)', 'void Opt(int a) { }', 'void Opt(int a, CancellationToken ct = default) { }', ['optional-param']],
  ['Req(int)', 'void Req(int a, int b) { }', 'void Req(int a) { }', ['param-removed']],
  ['Nullable(string?, int[]?)', 'void Nullable(string s, int[] a) { }', 'void Nullable(string? s, int[]? a) { }', ['body']],
  ['Q(int?)', 'void Q(int x) { }', 'void Q(int? x) { }', ['type-changed']],
  ['Prm(params int[])', 'void Prm(int[] a) { }', 'void Prm(params int[] a) { }', ['type-changed']],
  ['This(this Foo)', 'void This(Foo a) { }', 'void This(this Foo a) { }', ['type-changed']],
  ['Scp(Span)', 'void Scp(Span<int> a) { }', 'void Scp(scoped Span<int> a) { }', ['body']],
  ['Gen<1>(T)', 'T Gen<T>(T a) where T : class { }', 'T Gen<T>(T a) where T : struct { }', ['type-changed']],
  ['Awt()', 'int Awt() => 1;', 'Task<int> Awt() => 1;', ['async-changed', 'return-changed']],
  ['Pub(E)', 'Task Pub(E e) => x;', 'async Task Pub(E e) { }', ['body']],
  ['Att(long)', 'void Att([Range(0, 9)] long a) { }', 'void Att(long a) { }', ['body']],
  ['Prot()', 'protected void Prot() { }', 'protected internal void Prot() { }', ['body']],
  ['Stat()', 'public void Stat() { }', 'public static void Stat() { }', ['access-changed']],
  ['Sealed()', 'public override string Sealed() { }', 'public sealed override string Sealed() { }', ['body']],
];
const csLines = (/** @type {number} */ i) => CS_SIGS.map((m) => m[i]).join('\n  ');
/** Files by name rule: [path, class, header comment, line after the namespace, body-change expected]. */
/** @type {any[][]} */
const CS_RULES = [
  ['src/Shop/Pages/Foo.g.i.cs', 'GenI', '', '', ABSENT], ['src/Shop/Main.designer.cs', 'Designer', '', '', ABSENT], ['src/Shop/Api.generated.cs', 'Gen', '', '', ABSENT],
  ['src/Shop/Migrations/20231105123456_X.cs', 'Mig', '', 'public partial class Ef : Migration { }', ABSENT],
  ['src/Shop/Migrations/20250420_Routine.cs', 'Routine', '', 'public class Rt : IAsyncMigrationRoutine { }', ['body']],
  ['src/Shop/Migrations/BillingModelSnapshot.cs', 'Snap', '', 'partial class BillingModelSnapshot : ModelSnapshot { }', ABSENT],
  ['src/Shop/ViewModelSnapshot.cs', 'ViewSnap', '', 'public class ViewModelSnapshot : ObservableObject { }', ['body']],
  ['src/Shop/Doc.cs', 'Doc', '/// <auto-generated/>', '', ABSENT], ['src/Shop/Late.cs', 'Late', '', '// <auto-generated>', ['body']],
  ['src/Shop/bin/Debug/B.cs', 'Bin', '', '', ABSENT], ['src/Shop/objects/O.cs', 'Obj', '', '', ['body']],
];
const csRule = (/** @type {any[]} */ r, /** @type {boolean} */ head) => `${r[2]}\nnamespace Shop;\n${r[3]}\npublic class ${r[1]} { public void Run() { ${head ? 'Probe.Ping();' : ''} } }\n`;
/** Test-shaped file names that call Probe.Ping: [path, class, a test?]. */
/** @type {any[][]} */
const CS_TESTS = [['src/Shop/ItemTests.cs', 'ItemTests', true], ['tests/Billing.UnitTests/A.cs', 'UnitA', true], ['src/Shop/SpeedTest.cs', 'SpeedTest', false],
  ['src/Shop/Contests.cs', 'Contests', false], ['src/Shop/Tests/B.cs', 'DirB', false], ['src/Foo.Tests.Utils/U.cs', 'Utils', false]];
const csTest = (/** @type {any[]} */ t) => `namespace Shop;\n\npublic class ${t[1]} { public void Run() { Probe.Ping(); } }\n`;

/** C#: a web project with a controller, a partial class, an interface, an extension method, a top-level program, a test project, generated and build-output files. */
const CS = {
  base: {
    [`${CS_S}Shop.csproj`]: '<Project Sdk="Microsoft.NET.Sdk.Web"></Project>\n', [`${CS_S}PriceService.cs`]: CS_SVC_BASE,
    [`${CS_S}Ledger.cs`]: CS_LEDGER, [`${CS_S}Bad.cs`]: CS_BAD, [`${CS_S}Io.cs`]: CS_IO, 'src/Tool/Use.cs': CS_IO_TOOL,
    [`${CS_S}Sig.cs`]: `namespace Shop;\npublic class Sig\n{\n  ${csLines(1)}\n}\n`,
    ...Object.fromEntries(CS_RULES.map((r) => [r[0], csRule(r, false)])), ...Object.fromEntries(CS_TESTS.map((t) => [t[0], csTest(t)])),
    [`${CS_S}PriceService.Partial.cs`]: CS_PARTIAL, [`${CS_S}PriceExtensions.cs`]: CS_EXT, [`${CS_S}Pricing.cs`]: CS_IFACE,
    [`${CS_S}OrdersController.cs`]: CS_CTRL, 'src/Other/Other.cs': CS_OTHER, 'src/Tool/Program.cs': CS_PROGRAM,
    'src/Tool/Tool.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n',
    'tests/Shop.Tests/Shop.Tests.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>\n', 'tests/Shop.Tests/PriceTests.cs': CS_TEST,
    [`${CS_S}PriceService.g.cs`]: CS_GEN, [`${CS_S}Form.Designer.cs`]: CS_GEN.replace('Generated', 'Designed'),
    [`${CS_S}obj/Debug/Temp.cs`]: CS_GEN.replace('Generated', 'Built'),
  },
  change: {
    [`${CS_S}Sig.cs`]: `namespace Shop;\npublic class Sig\n{\n  ${csLines(2)}\n}\n`, ...Object.fromEntries(CS_RULES.map((r) => [r[0], csRule(r, true)])),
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

const LED = 'src/Shop/Ledger.cs';
const lg = (/** @type {string} */ needle, /** @type {string} */ name, /** @type {number} */ offset = 0) => cs(LED, needle, name, offset);
const ln = (/** @type {string} */ needle) => lineOf(CS_LEDGER, needle);
const syn = ['syntax-only-index'];
const GROUPS = [['A', 'Return'], ['B', 'Named argument'], ['C', 'Conditional'], ['D', 'Collection expression']];
const sigKinds = Object.fromEntries(CS_SIGS.map((m) => [`Sig.${m[0]}`, m[3]]));
const ruleKinds = Object.fromEntries(CS_RULES.map((r) => [`${r[1]}.Run()`, r[4]]));
const pingers = [...CS_RULES.filter((r) => !r[0].includes('/bin/')).map((r) => caller(`${r[1]}.Run()`, r[0], [4])), ...CS_TESTS.map((t) => caller(`${t[1]}.Run()`, t[0], [3], t[2]))];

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
  // ---- Ported from the old syntactic-index, signature and rules tests (Part G2)
  row('MCP-600', 'C#: a call on a static factory result is typed by its return type; an untyped lambda parameter is unresolved', 'R-MCP-60', 'csShop',
    'callers_of', lg('void Put(string s)', 'Put'), callersAre([caller('Use.Go()', LED, [ln('Repo.Create().Put')])], ['unresolved-receivers', ...syn])),
  row('MCP-601', 'C#: a call with optional and params arguments reaches the longer overload only', 'R-MCP-60', 'csShop',
    'callers_of', lg('void Put(Item i', 'Put'), callersAre([caller('Use.Go()', LED, [ln('r.Put(new Item()')])], ['unresolved-receivers', ...syn])),
  row('MCP-602', 'C#: `: base(1)` is a call of the base constructor, listed under the derived constructor', 'R-MCP-60', 'csShop',
    'callers_of', lg('public Parent(int x)', 'Parent'), callersAre([caller('new Repo()', LED, [ln('public Repo() : base')])], syn)),
  row('MCP-603', 'C#: a derived class without a constructor calls the base one implicitly, and the answer says so', 'R-MCP-61', 'csShop',
    'callers_of', lg('public Parent() {', 'Parent'), callersAre([], ['implicit-calls-not-listed', ...syn])),
  row('MCP-604', 'C#: an inherited method is called bare and through `this`', 'R-MCP-60', 'csShop',
    'callers_of', lg('void Chat(', 'Chat'), callersAre([caller('Repo.Talk()', LED, [ln('void Talk'), ln('void Talk')])], syn)),
  row('MCP-605', 'C#: a call chained on an instance method result is typed by its return type', 'R-MCP-60', 'csShop',
    'callers_of', lg('void Touch()', 'Touch'), callersAre([caller('Use.Go()', LED, [ln('r.Get().Touch()')])], syn)),
  row('MCP-606', 'C#: `var c = new Maker().Build()` types c by the chain, so c.Close() is Client.Close, not Maker.Close', 'R-MCP-60', 'csShop',
    'callers_of', lg('class Client', 'Close'), callersAre([caller('Use.Go()', LED, [ln('var c = new Maker()')])], syn)),
  row('MCP-607', 'C#: m.Close() on `var m = new Maker()` is Maker.Close only', 'R-MCP-60', 'csShop',
    'callers_of', lg('class Maker', 'Close', 0), callersAre([caller('Use.Go()', LED, [ln('var m = new Maker()')])], syn)),
  ...GROUPS.map(([name, where], i) => row(`MCP-${608 + i}`, `C#: a method group in a ${where.toLowerCase()} is a value use, beside the direct call`, 'R-MCP-61', 'csShop',
    'callers_of', lg(`static void ${name}()`, name), callersAre([caller('Groups.Use(bool)', LED, [ln('void Use(bool c)')])], ['referenced-as-value', ...syn]))),

  row('MCP-612', 'C#: a field is hidden by a typed pattern local, and an untyped one leaves the name unresolved', 'R-MCP-60', 'csShop',
    'callers_of', lg('class Foo', 'M'), callersAre([caller('Pat.Case(object)', LED, [ln('void Case')]), caller('Pat.Is(object)', LED, [ln('void Is')]), caller('Pat.Types(Foo, Foo?, Foo)', LED, [ln('void Types'), ln('void Types'), ln('void Types')])], ['unresolved-receivers', ...syn])),
  row('MCP-613', 'C#: the field types the name where no local hides it', 'R-MCP-60', 'csShop',
    'callers_of', lg('class Bar', 'M'), callersAre([caller('Pat.Plain()', LED, [ln('void Plain')])], ['unresolved-receivers', ...syn])),
  row('MCP-614', 'C#: a property is read and written on typed receivers; an initializer and a same-named local are not uses', 'R-MCP-61', 'csShop',
    'callers_of', lg('public int Count', 'Count'), callersAre([caller('Box.Mix(Box)', LED, [ln('void Mix'), ln('void Mix')])], ['dispatch-not-followed', 'unresolved-receivers', ...syn])),
  row('MCP-615', 'C#: an indexer lists element accesses on typed receivers', 'R-MCP-61', 'csShop',
    'callers_of', lg('public int this[int i]', 'this'), callersAre([caller('Box.First()', LED, [ln('int First')]), caller('Box.Mix(Box)', LED, [ln('void Mix')])], ['dispatch-not-followed', ...syn])),
  row('MCP-616', 'C#: an override lists calls written on its base type, labelled', 'R-MCP-61', 'csShop',
    'callers_of', lg('class Leaf', 'Step'), { data: { complete: false, callers: unordered([{ label: 'Base.Template()', via: 'override' }, { label: 'Walk.R(Base, Leaf, Ctl)', callSiteLines: [ln('class Walk'), ln('class Walk')] }]), reasonCodes: unordered(['dispatch-not-followed', ...syn]) } }),
  row('MCP-617', 'C#: a public method of a class on an outside base is not complete', 'R-MCP-61', 'csShop',
    'callers_of', lg('class Ctl', 'Act'), callersAre([caller('Walk.R(Base, Leaf, Ctl)', LED, [ln('class Walk')])], ['dispatch-not-followed', ...syn])),
  row('MCP-618', 'C#: a name an outside base inherits hides the indexed type of that name', 'R-MCP-60', 'csShop',
    'callers_of', lg('class User', 'IsIn'), callersAre([caller('Peer.X(User)', LED, [ln('class Peer')])], ['unresolved-receivers', ...syn])),
  row('MCP-619', 'C#: a file that cannot be read as C# makes the answer say so, for the names it uses', 'R-MCP-61', 'csShop',
    'callers_of', lg('static bool Check()', 'Check'), callersAre([caller('Emails.R()', LED, [ln('class Emails')])], ['files-not-indexed', 'unresolved-receivers', ...syn])),
  row('MCP-620', 'C#: an extension method is a caller in its static form; the receiver form on a string is unresolved', 'R-MCP-60', 'csShop',
    'callers_of', lg('static string Shout', 'Shout'), callersAre([caller('Emails.R()', LED, [ln('class Emails')])], ['unresolved-receivers', ...syn])),
  row('MCP-621', 'C#: an extension method is called on its `this` type in both forms', 'R-MCP-60', 'csShop',
    'callers_of', lg('static void Spin', 'Spin'), callersAre([caller('Exts.R(Foo)', LED, [ln('class Exts'), ln('class Exts')])], syn)),
  row('MCP-622', 'C#: a global using holds in its own project only', 'R-MCP-60', 'csShop',
    'callers_of', cs('src/Shop/Io.cs', 'static bool Exists', 'Exists'), callersAre([caller('V.R()', 'src/Shop/Io.cs', [4])], syn)),
  row('MCP-623', 'C#: a call through a generic interface reaches the implementation, labelled', 'R-MCP-61', 'csShop',
    'callers_of', lg('public void Save(Item item)', 'Save'), { data: { complete: false, callers: [{ label: 'Use.Go()', via: 'interface', callSiteLines: [ln('((IRepo<Item>)r)')] }], reasonCodes: unordered(['dispatch-not-followed', ...syn]) } }),
  kindsRow('MCP-624', 'C#: header changes by kind: defaults, optional and removed parameters, ?, params, this, constraints, async, static; nullable and attribute edits are no kind', 'csShop', sigKinds),
  kindsRow('MCP-625', 'C#: generated by name or header, EF migrations and snapshots, and build output are not changes; look-alikes are', 'csShop', ruleKinds),
  row('MCP-626', 'C#: callers in test projects, *Tests.cs and tests/ are tests; SpeedTest.cs, Contests.cs and Foo.Tests.Utils are not; generated files are read for calls', 'R-MCP-65', 'csShop',
    'callers_of', lg('static void Ping', 'Ping'), callersAre(pingers, syn)),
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
