// @ts-check
'use strict';
// Java through the MCP server, headless (SPEC.md R-MCP-60 to R-MCP-66): the fixture
// repository and its rows. Row format: ../scenarios.js; helpers: ./rows.js.

const { unordered, ABSENT } = require('../../harness/expect');
const { row, kindsRow, caller, callersAre, locIn, SYN } = require('./rows');

const JAVA_P = 'src/main/java/shop/';
const JAVA_SVC_BASE = `package shop;

import java.util.List;

public class PriceService {
    public PriceService() {
        this(1);
    }

    public PriceService(int scale) {
    }

    /** Sums a basket. */
    public double total(double price, int qty) {
        return price * qty;
    }

    public double total(double price, long qty) {
        return price * qty;
    }

    public double total(double price, int qty, double tax) {
        return price * qty * tax;
    }

    public final double fee(double t) {
        return t + 1;
    }

    public static double rate() {
        return 0.2;
    }

    public final int count(List<String> xs) {
        return xs.size();
    }

    public final String join(String sep, String... parts) {
        return sep;
    }

    public final void load(String path) {
    }

    public final String tag(String... parts) {
        return "";
    }

    final void audit() {
    }

    public final void lock() {
    }

    public final Helper helper() {
        return new Helper();
    }

    public final void gone() {
    }
}
`;
const JAVA_SVC_HEAD = JAVA_SVC_BASE
  .replace('/** Sums a basket. */', '/** Sums a basket, quantity first. */')
  .replace('return t + 1;', 'return t + 2;')
  .replace('public static double rate()', 'public double rate()')
  .replace('public final int count(List<String> xs)', 'public final long count(List<String> xs)')
  .replace('String sep, String... parts', 'String sep, String[] parts')
  .replace('public final void load(String path) {', 'public final void load(String path) throws java.io.IOException {')
  .replace('final void audit() {', 'public final void audit() {')
  .replace('public final void lock() {', 'private final void lock() {')
  .replace('    public final void gone() {\n    }\n', '    public final void fresh() {\n    }\n');
const JAVA_HELPER = `package shop;

public class Helper {
    public final void assist() {
    }
}
`;
const JAVA_ORDERS = `package shop;

import static shop.PriceService.rate;

import java.util.function.DoubleUnaryOperator;

public class Orders {
    private final PriceService prices = new PriceService();

    public double create(double p) {
        double t = prices.total(p, 2);
        double u = prices.total(p, 2, 0.5);
        DoubleUnaryOperator f = prices::fee;
        prices.helper().assist();
        Runnable r = new Runnable() {
            public void run() {
                prices.fee(1);
            }
        };
        prices.tag();
        return prices.fee(t) + rate() + u;
    }

    public double ambiguous(double p, Object q) {
        return prices.total(p, q);
    }
}
`;
const JAVA_OTHER = `package other;

public class PriceService {
    public double total(double price, int qty) {
        return 0;
    }

    public static void use() {
        new PriceService().total(1, 2);
    }
}
`;
const JAVA_IFACE = `package shop;

public interface Pricing {
    double quote(double p);

    default double twice(double p) {
        return quote(p) * 2;
    }
}
`;
const JAVA_IMPL = `package shop;

import lombok.Data;

@Data
public class Basket implements Pricing {
    public double quote(double p) {
        return p;
    }
}
`;
const JAVA_TEST = `package shop;

public class OrdersTest {
    public void createsAnOrder() {
        new Orders().create(3);
    }
}
`;
const JAVA_GEN = `package shop;

public class Generated {
    public static void make() {
        new PriceService().fee(1);
    }
}
`;

const JAVA_LEDGER = `package shop;

public class Ledger {
    public Ledger() { } public <T> void ping() { }
    public static Ledger open() { return new Ledger(); }
    public void close() { helper(); }
    private void helper() { }
}

class Desk extends Ledger {
    Ledger field;
    void a(Ledger l, Object o) {
        field.ping();
        ((Ledger) o).ping();
        super.ping();
        ping();
        this.ping();
        // l.ping();
        String s = "l.ping()";
        Ledger.open();
    }
    void b(Ledger l) {
        var v = new Ledger();
        v.ping();
        l.<String>ping();
    }
    Pricing make(Ledger c) {
        return new Pricing() {
            public double quote(double p) { return p; }
            void help(Ledger k) { k.ping(); }
        };
    }
}
`;
const JAVA_MODE = `package shop;

enum Mode {
    FAST(1), SLOW(2, java.util.Collections.<String, Integer>emptyMap()), NONE;
    Mode(int n) { }
    Mode(int n, java.util.Map<String, Integer> m) { }
    Mode() { }
}
`;
const JAVA_SHAPES = `package shop;

import java.util.List;
import java.util.Map;

public class Shapes {
    public Shapes(int a, int... flags) { }
    public void req(int a, String b) { }
    public void opt(int a, String b) { }
    public void rem(int a, String b) { }
    public void ty(int a) { }
    public void gen(List<String> a) { }
    public <T> void tp(T a) { }
    @Deprecated public void dec(int a) { }
    public void thrRm() throws java.io.IOException { }
    public void prot() { }
    public void both(int a) { }
    public void own() { char c = '}'; String s = "}\\"{"; Runnable r = () -> { throw new LambdaOnly(); }; }
    @Override @SuppressWarnings({"a", "b"}) public <T extends Comparable<? super T>> void sig(final List<T> xs, String b[], Object... args) { }
    public int[] arr()[] { return null; }
    record Point(int x, int y) { Point { } }
}
`;
const JAVA_SHAPES_HEAD = JAVA_SHAPES
  .replace('Shapes(int a, int... flags) { }', 'Shapes(int a, int... flags) { a++; }')
  .replace('req(int a, String b)', 'req(int a, String b, long c)').replace('opt(int a, String b)', 'opt(int a, String b, long... c)')
  .replace('rem(int a, String b)', 'rem(int a)').replace('ty(int a)', 'ty(long a)').replace('List<String> a', 'List<? extends String> a')
  .replace('<T> void tp', '<T extends Number> void tp').replace('@Deprecated public void dec(int a)', 'public void dec(final int a)')
  .replace(' throws java.io.IOException', '').replace('public void prot', 'protected void prot').replace('public void both(int a)', 'void both(int a, int b)')
  .replace('String s = "}', 'throw new IllegalStateException(); String s = "}').replace('Object... args) { }', 'Object... args) { a++; }')
  .replace('Point { }', 'Point { if (x < 0) throw new IllegalArgumentException(); }');
const PB = '// Generated by the protocol buffer compiler.  DO NOT EDIT!\npackage shop;\n\nclass Pb {\n    void m() { }\n}\n';
const ANNO = 'package shop;\n\n@Generated("tool")\nclass Anno {\n    void m() { }\n}\n';
const PROSE = 'package shop;\n\n/** Generated code is not edited by hand. */\nclass Prose {\n    void m() { }\n}\n';
const OUT = 'package shop;\n\nclass Out {\n    void m() { }\n}\n';
const moved = (/** @type {string} */ t) => t.replace('m() { }', 'm() { go(); }');
const unitIn = (/** @type {string} */ name) => `package shop;\n\nclass ${name} {\n    void run(Ledger l) {\n        l.close();\n    }\n}\n`;

/** Java: overloads, constructors, a static import, an interface with an implementation, Lombok, a look-alike class, generated sources. */
const JAVA = {
  base: {
    [`${JAVA_P}PriceService.java`]: JAVA_SVC_BASE, [`${JAVA_P}Helper.java`]: JAVA_HELPER, [`${JAVA_P}Orders.java`]: JAVA_ORDERS,
    'src/main/java/other/PriceService.java': JAVA_OTHER, [`${JAVA_P}Pricing.java`]: JAVA_IFACE, [`${JAVA_P}Basket.java`]: JAVA_IMPL,
    'src/test/java/shop/OrdersTest.java': JAVA_TEST,
    [`${JAVA_P}TagTests.java`]: 'package shop;\n\npublic class TagTests {\n    void tags(PriceService p) {\n        p.tag();\n    }\n}\n', 'build/generated-sources/shop/Generated.java': JAVA_GEN,
    [`${JAVA_P}Ledger.java`]: JAVA_LEDGER, [`${JAVA_P}Mode.java`]: JAVA_MODE, [`${JAVA_P}Shapes.java`]: JAVA_SHAPES,
    [`${JAVA_P}LedgerIT.java`]: unitIn('LedgerIT'), [`${JAVA_P}LedgerTestCase.java`]: unitIn('LedgerTestCase'), [`${JAVA_P}Contest.java`]: unitIn('Contest'), [`${JAVA_P}TestUtils.java`]: unitIn('TestUtils'),
    [`${JAVA_P}Pb.java`]: PB, [`${JAVA_P}Anno.java`]: ANNO, [`${JAVA_P}Prose.java`]: PROSE, 'out/production/shop/Out.java': OUT,
  },
  change: {
    [`${JAVA_P}PriceService.java`]: JAVA_SVC_HEAD, 'build/generated-sources/shop/Generated.java': JAVA_GEN.replace('fee(1)', 'fee(2)'),
    [`${JAVA_P}Shapes.java`]: JAVA_SHAPES_HEAD,
    [`${JAVA_P}Pb.java`]: moved(PB), [`${JAVA_P}Anno.java`]: moved(ANNO), [`${JAVA_P}Prose.java`]: moved(PROSE), 'out/production/shop/Out.java': moved(OUT),
    [`${JAVA_P}Pricing.java`]: JAVA_IFACE.replace('* 2;', '* 3;'), [`${JAVA_P}Basket.java`]: JAVA_IMPL.replace('return p;', 'return p + 0;'),
  },
  typescript: false,
};

const java = locIn(JAVA);
const LEDGER = 'src/main/java/shop/Ledger.java';
const JS = 'src/main/java/shop/PriceService.java';
const JO = 'src/main/java/shop/Orders.java';

/** @type {import('../scenarios').Row[]} */
const rows = [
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
  kindsRow('MCP-500', 'Java: parameter, generic, access and throw changes; annotation, final and throws-removed edits are only a body change', 'javaShop', {
    'Shapes.req(int, String, long)': ['required-param'], 'Shapes.opt(int, String, long...)': ['optional-param'], 'Shapes.rem(int)': ['param-removed'],
    'Shapes.ty(long)': ['type-changed'], 'Shapes.gen(List)': ['type-changed'], 'Shapes.tp(T)': ['type-changed'], 'Shapes.dec(int)': ['body'], 'Shapes.thrRm()': ['body'],
    'Shapes.prot()': ['access-changed'], 'Shapes.both(int, int)': ['required-param', 'access-changed'], 'Shapes.own()': ['new-throw'],
    'Shapes.sig(List, String[], Object...)': ['body'], 'new Shapes(int, int...)': ['body'], 'new Shapes.Point(int, int)': ['new-throw'],
    'Pb.m()': ABSENT, 'Anno.m()': ABSENT, 'Prose.m()': ['body'], 'Out.m()': ABSENT }),
  row('MCP-501', 'Java: a field, a cast, super, an inherited bare call, this, a var and a type argument all call; a comment, a string and an anonymous class declaration do not', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Ledger.java', 'void ping', 'ping'),
    callersAre([caller('Desk.a(Ledger, Object)', LEDGER, [13, 14, 15, 16, 17]), caller('Desk.b(Ledger)', LEDGER, [24, 25]), caller('Desk.make(Ledger)', LEDGER, [30])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-502', 'Java: a bare call in the same class and a static call on the type', 'R-MCP-60', 'javaShop',
    'callers_of', java('src/main/java/shop/Ledger.java', 'void helper', 'helper'), callersAre([caller('Ledger.close()', LEDGER, [6])], SYN)),
  row('MCP-503', 'Java: a static call on the type is a caller', 'R-MCP-60', 'javaShop',
    'callers_of', java('src/main/java/shop/Ledger.java', 'Ledger open', 'open'), callersAre([caller('Desk.a(Ledger, Object)', LEDGER, [20])], SYN)),
  row('MCP-504', 'Java: *IT and *TestCase classes are tests; Contest and TestUtils are not', 'R-MCP-60', 'javaShop',
    'callers_of', java('src/main/java/shop/Ledger.java', 'void close', 'close'),
    callersAre([caller('LedgerIT.run(Ledger)', `${JAVA_P}LedgerIT.java`, [5], true), caller('LedgerTestCase.run(Ledger)', `${JAVA_P}LedgerTestCase.java`, [5], true),
      caller('Contest.run(Ledger)', `${JAVA_P}Contest.java`, [5]), caller('TestUtils.run(Ledger)', `${JAVA_P}TestUtils.java`, [5])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-505', 'Java: enum constants call the constructor by argument count; explicit type arguments add none', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Mode.java', 'Mode(int n)', 'Mode'), callersAre([caller('Mode', `${JAVA_P}Mode.java`, [4])], SYN)),
  row('MCP-506', 'Java: the two-argument enum constructor has the same call', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Mode.java', 'Mode(int n, ', 'Mode'), callersAre([caller('Mode', `${JAVA_P}Mode.java`, [4])], SYN)),
  row('MCP-507', 'Java: the no-argument enum constructor has the same call', 'R-MCP-61', 'javaShop',
    'callers_of', java('src/main/java/shop/Mode.java', 'Mode() {', 'Mode'), callersAre([caller('Mode', `${JAVA_P}Mode.java`, [4])], SYN)),
  { id: 'MCP-508', name: 'Java: get_change shows annotations, final and array brackets dropped, varargs and bounded generics kept', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{Shapes.sig(List, String[], Object...)}' } },
    then: { data: { baseSig: '<T extends Comparable<? super T>> (List<T> xs, String[] b, Object... args): void', headSig: '<T extends Comparable<? super T>> (List<T> xs, String[] b, Object... args): void' } } },
  { id: 'MCP-509', name: 'Java: get_change shows a constructor without a return type', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{new Shapes(int, int...)}' } },
    then: { data: { baseSig: '(int a, int... flags)', headSig: '(int a, int... flags)' } } },
  { id: 'MCP-510', name: 'Java: a compact record constructor has no parameter list of its own', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{new Shapes.Point(int, int)}' } },
    then: { data: { baseSig: '(record components)', headSig: '(record components)' } } },
  { id: 'MCP-172', name: 'Java: get_change gives signatures with the added throws clause', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{PriceService.load(String)}' } },
    then: { data: { baseSig: '(String path): void', headSig: '(String path): void throws java.io.IOException', kinds: [{ id: 'new-throw' }], callers: [] } } },
];

module.exports = { repo: JAVA, session: 'javaShop', rows };
