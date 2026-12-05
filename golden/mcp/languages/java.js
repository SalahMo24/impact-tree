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

/** Java: overloads, constructors, a static import, an interface with an implementation, Lombok, a look-alike class, generated sources. */
const JAVA = {
  base: {
    [`${JAVA_P}PriceService.java`]: JAVA_SVC_BASE, [`${JAVA_P}Helper.java`]: JAVA_HELPER, [`${JAVA_P}Orders.java`]: JAVA_ORDERS,
    'src/main/java/other/PriceService.java': JAVA_OTHER, [`${JAVA_P}Pricing.java`]: JAVA_IFACE, [`${JAVA_P}Basket.java`]: JAVA_IMPL,
    'src/test/java/shop/OrdersTest.java': JAVA_TEST,
    [`${JAVA_P}TagTests.java`]: 'package shop;\n\npublic class TagTests {\n    void tags(PriceService p) {\n        p.tag();\n    }\n}\n', 'build/generated-sources/shop/Generated.java': JAVA_GEN,
  },
  change: {
    [`${JAVA_P}PriceService.java`]: JAVA_SVC_HEAD, 'build/generated-sources/shop/Generated.java': JAVA_GEN.replace('fee(1)', 'fee(2)'),
    [`${JAVA_P}Pricing.java`]: JAVA_IFACE.replace('* 2;', '* 3;'), [`${JAVA_P}Basket.java`]: JAVA_IMPL.replace('return p;', 'return p + 0;'),
  },
  typescript: false,
};

const java = locIn(JAVA);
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
  { id: 'MCP-172', name: 'Java: get_change gives signatures with the added throws clause', requirement: 'R-MCP-66', session: 'javaShop',
    when: { tool: 'get_change', args: { id: '$change{PriceService.load(String)}' } },
    then: { data: { baseSig: '(String path): void', headSig: '(String path): void throws java.io.IOException', kinds: [{ id: 'new-throw' }], callers: [] } } },
];

module.exports = { repo: JAVA, session: 'javaShop', rows };
