// @ts-check
'use strict';
// Python through the MCP server, headless (SPEC.md R-MCP-60 to R-MCP-66): the fixture
// repository and its rows. Row format: ../scenarios.js; helpers: ./rows.js.

const { unordered, ABSENT } = require('../../harness/expect');
const { lineOf } = require('../repos');
const { row, kindsRow, caller, callersAre, locIn, SYN } = require('./rows');

const PY_MODELS_BASE = `from typing import Dict, List, Literal, Optional, Union


class Base:
    def describe(self):
        return "base"

    def reset(self):
        return None


class Cart(Base):
    def __init__(self, items):
        self.items = items

    def describe(self):
        return "cart"

    def __len__(self):
        return len(self.items)

    @property
    def size(self):
        return len(self.items)

    @size.setter
    def size(self, value):
        self.items = self.items[:value]

    def add(self, item):
        self.items.append(item)
        return self.helper()

    def helper(self):
        return super().reset()

    @classmethod
    def empty(cls):
        return cls([])


def make(kind: Optional[str] = None) -> Cart:
    return Cart([])


def ship(cart: Cart, express=False):
    return cart.add(1)


def label(x: Optional[int]) -> str:
    return str(x)


def weigh(a, b):
    return a


def fee(rate=1):
    return rate


def charge(amount, *, currency="EUR"):
    return amount


def gone():
    return 0


async def fetch(url):
    return url


def outer():
    def inner():
        return 1
    return inner()


class Mid(Base):
    pass


class Deep(Mid):
    def reset(self):
        return super().reset()

    def again(self):
        return self.reset()

    class Inner:
        def reset(self):
            return 2

        def go(self):
            return self.reset()


class Crate(Cart):
    pass


class Kit:
    def rename(self, a):
        return a

    def meth(self, a):
        return a

    @staticmethod
    def keep(a, b):
        return a


def move(a, b):
    return a


def slot(a, b):
    return a


def respell(x: Union[int, str], y: List[Dict[str, int]]) -> Optional[int]:
    return 1


def real(a: Optional[int], b: Literal["x", "y"]):
    return a


def lines(x: Dict[str, int], y="a"):
    return x


def nested(x):
    return x


def bare(x):
    try:
        return x
    except ValueError:
        return None


def one(x): return x


def docd(x):
    return x


def optional(a, b):
    return a
`;
const PY_MODELS_HEAD = PY_MODELS_BASE
  .replace('return "cart"', 'return "a cart"')
  .replace('def ship(cart: Cart, express=False):', 'def ship(cart: Cart, express=False, gift: bool = False):')
  .replace('def label(x: Optional[int]) -> str:', 'def label(x: int | None) -> str:\n    if x is None:\n        raise ValueError("x")')
  .replace('def weigh(a, b):\n    return a', 'def weigh(a):\n    return a')
  .replace('def fee(rate=1):', 'def fee(rate=2):')
  .replace('def charge(amount, *, currency="EUR"):', 'def charge(amount, currency, *, rounding=None):')
  .replace('def gone():\n    return 0\n\n\n', '')
  .replace('async def fetch(url):\n    return url', 'def fetch(url) -> str:\n    return url')
  .replace('        return 1\n    return inner()', '        return 2\n    return inner()')
  .replace('        self.items = self.items[:value]', '        self.items = self.items[: value + 0]')
  .replace('    def rename(self, a):', '    def rename(me, a):')
  .replace('    def meth(self, a):', '    @staticmethod\n    def meth(a):')
  .replace('def move(a, b):', 'def move(a, *, b):')
  .replace('def slot(a, b):', 'def slot(a, /, b):')
  .replace('def respell(x: Union[int, str], y: List[Dict[str, int]]) -> Optional[int]:', 'def respell(x: str | int, y: list[dict[str, int]]) -> int | None:')
  .replace('def real(a: Optional[int], b: Literal["x", "y"]):', 'def real(a: int, b: Literal["y", "x"]):')
  .replace('def lines(x: Dict[str, int], y="a"):', 'def lines(\n    x: Dict[\n        str,\n        int,\n    ],\n    y = "a",\n):')
  .replace('def nested(x):\n    return x', 'def nested(x):\n    def inner():\n        raise Inner()\n    return x')
  .replace('        return None\n\n\ndef one(x): return x', '        raise\n\n\ndef one(x): raise Boom')
  .replace('def docd(x):\n    return x', 'def docd(x):\n    "raise Doc"  # raise Commented\n    return x')
  .replace('def optional(a, b):', 'def optional(a, b=1):')
  + '\n\ndef fresh():\n    return 1\n';
const PY_SERVICE = `import shop.models as m
from .models import Cart, ship as send, make
from . import models
from shop.models import (
    fee,
    charge,
)


def register(handler):
    return handler


@register
def on_done(result):
    return result


def checkout(cart: "Cart", other: Optional[Cart] = None):
    cart.describe()
    other.helper()
    c = Cart([1])
    c.size = 3
    n = c.size
    send(c)
    m.ship(c)
    models.weigh(1, 2)
    make().add(2)
    register(on_done)
    unknown.add(3)
    return fee() + charge(1, currency="USD")


def shadow():
    send = print
    return send(1)
`;
const PY_APP = `from flask import Flask
from shop.service import checkout

app = Flask(__name__)


@app.post("/checkout")
def handle():
    return checkout(None)
`;
const PY_TEST = `from shop.models import ship


def test_ship():
    assert ship(None) is None
`;
const PY_CONFTEST = `from shop.models import fee


def fixture_fee():
    return fee()
`;
const PY_PB2 = `from shop.models import ship


def from_proto():
    return 1
`;

const PY_EXTRA = `import shop.models
from shop.models import *
from shop.models import Cart as K, Crate


def dotted():
    return shop.models.fee()


def star():
    return fee()


def shadow_param(weigh):
    return weigh(1)


def typed(c: K | None, d: "K"):
    c.helper()
    d.__len__()
    e = K([])
    K.empty()
    return e.helper()


def build():
    return Crate([])


def quiet(r):
    s = "fee()"  # fee()
    t = r.size
    return s + t
`;
/** A user of fee() in a file named \`path\`. */
const feeUser = (/** @type {string} */ fn) => `from shop.models import fee\n\n\ndef ${fn}():\n    return fee()\n`;
/** Changed files that are source or not by their path or header: path -> [function, text before it]. */
const PY_FILES = {
  'shop/svc_pb2_grpc.py': ['grpc_fn', ''], 'shop/hdr.py': ['hdr_fn', '# Generated by the compiler\n'], 'build/lib/x.py': ['build_fn', ''],
  'a/site-packages/y.py': ['site_fn', ''], 'my_venv/x.py': ['venv_like', ''], 'pkg/build/x.py': ['nested_build', ''],
  'distro/x.py': ['distro_fn', ''], 'shop/late.py': ['late_fn', 'import os\n# Generated by tool\n'],
};
const pyFile = (/** @type {number} */ n) => Object.fromEntries(Object.entries(PY_FILES).map(([f, [fn, pre]]) => [f, `${pre}def ${fn}():\n    return ${n}\n`]));

/** Python: a package with every import form, classes with a base, properties, a Flask route, tests and generated modules. */
const PY = {
  base: {
    'shop/__init__.py': '', 'shop/models.py': PY_MODELS_BASE, 'shop/service.py': PY_SERVICE, 'shop/app.py': PY_APP,
    'tests/test_models.py': PY_TEST, 'shop/conftest.py': PY_CONFTEST, 'shop/extra.py': PY_EXTRA,
    'shop/test_fee.py': feeUser('t1'), 'shop/fee_test.py': feeUser('t2'), 'tests/helpers.py': feeUser('t3'), 'shop/contest.py': feeUser('n1'), 'shop/testing.py': feeUser('n2'),
    'src/lib/__init__.py': 'import typing\nfrom ._core import build_lib\n\nif typing.TYPE_CHECKING:\n    from . import fields\n',
    'src/lib/_core.py': 'def build_lib():\n    return 1\n', 'src/lib/fields.py': 'def field():\n    return 1\n',
    'src/lib/user.py': 'from . import _core\n\n\ndef use():\n    return _core.build_lib()\n',
    'tests/test_lib.py': 'import lib\n\n\ndef test_lib():\n    return lib.build_lib(), lib.fields.field()\n',
    ...pyFile(0),
    'shop/sub/__init__.py': '', 'shop/sub/deep.py': 'from ..models import weigh\n\n\ndef deep():\n    return weigh(1)\n', 'shop/order_pb2.py': PY_PB2, '.venv/lib/site.py': 'def ship():\n    return 0\n',
  },
  change: { ...pyFile(1), 'shop/models.py': PY_MODELS_HEAD, 'shop/order_pb2.py': PY_PB2.replace('return 1', 'return 2'), '.venv/lib/site.py': 'def ship():\n    return 1\n' },
  typescript: false,
};

const py = locIn(PY);
const PM = 'shop/models.py';
const PS = 'shop/service.py';
const PX = 'shop/extra.py';
const DEEP = lineOf(PY_MODELS_HEAD, 'class Deep(Mid)');

/** @type {import('../scenarios').Row[]} */
const rows = [
  row('MCP-130', 'Python: a construction calls __init__ (directly and in a factory); cls() is not followed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def __init__', '__init__'),
    callersAre([caller('make', PM, [43]), caller('checkout', PS, [22]), caller('typed', PX, [21]), caller('build', PX, [27])], [...SYN, 'implicit-calls-not-listed'])),
  row('MCP-131', 'Python: an override is called through a string annotation; calls typed as the base are not followed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'return "a cart"', 'describe', -1),
    callersAre([caller('checkout', PS, [20])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-132', 'Python: super() reaches the base method', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def reset', 'reset'), callersAre([caller('Cart.helper', PM, [35]), caller('Deep.reset', PM, [DEEP + 2])], SYN)),
  row('MCP-133', 'Python: reading a property calls its getter', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def size(self):', 'size'), callersAre([caller('checkout', PS, [24])], SYN)),
  row('MCP-134', 'Python: assigning a property calls its setter', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def size(self, value)', 'size'), callersAre([caller('checkout', PS, [23])], SYN)),
  row('MCP-135', 'Python: self and an Optional annotation type the receiver', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def helper', 'helper'), callersAre([caller('Cart.add', PM, [32]), caller('checkout', PS, [21]), caller('typed', PX, [19, 23])], SYN)),
  row('MCP-136', 'Python: a call on a call result or an unknown name is counted, not listed', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def add', 'add'), callersAre([caller('ship', PM, [47])], [...SYN, 'unresolved-receivers'])),
  row('MCP-137', 'Python: an aliased import and a module alias are callers; a local that shadows the alias is not; a test is marked', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def ship', 'ship'), callersAre([caller('checkout', PS, [25, 26]), caller('test_ship', 'tests/test_models.py', [5], true)], SYN)),
  row('MCP-138', 'Python: `from . import module` then module.f(); `from ..module import f` from a subpackage', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'def weigh', 'weigh'), callersAre([caller('checkout', PS, [27]), caller('deep', 'shop/sub/deep.py', [5])], SYN)),
  row('MCP-139', 'Python: a parenthesised import; conftest.py is a test outside a tests folder too', 'R-MCP-65', 'pyShop',
    'callers_of', py(PM, 'def fee', 'fee'), callersAre([caller('checkout', PS, [31]), caller('fixture_fee', 'shop/conftest.py', [5], true), caller('dotted', PX, [7]), caller('star', PX, [11]),
      ...[['t1', 'shop/test_fee.py', true], ['t2', 'shop/fee_test.py', true], ['t3', 'tests/helpers.py', true], ['n1', 'shop/contest.py', false], ['n2', 'shop/testing.py', false]].map(([f, file, t]) => caller(/** @type {string} */ (f), /** @type {string} */ (file), [5], /** @type {boolean} */ (t)))], SYN)),
  row('MCP-140', 'Python: a decorated and registered function has no callers and says so', 'R-MCP-61', 'pyShop',
    'callers_of', py(PS, 'def on_done', 'on_done'), callersAre([], [...SYN, 'referenced-as-value'])),
  row('MCP-141', 'Python: a protocol method is called by Python itself', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def __len__', '__len__'), callersAre([caller('typed', PX, [20])], [...SYN, 'implicit-calls-not-listed'])),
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
    fresh: ['body'], gone: ['deleted'], 'Cart.add': ABSENT, from_proto: ABSENT,
    'Kit.rename': ['body'], 'Kit.meth': ['type-changed'], move: ['type-changed'], slot: ['type-changed'], respell: ['body'], real: unordered(['type-changed']),
    lines: ['body'], nested: ['body'], bare: ['body'], one: ['new-throw'], docd: ['body'], optional: ['optional-param-changed'],
    grpc_fn: ABSENT, hdr_fn: ABSENT, build_fn: ABSENT, site_fn: ABSENT, venv_like: ['body'], nested_build: ['body'], distro_fn: ['body'], late_fn: ['body'] }),
  { id: 'MCP-145', name: 'Python: get_change gives signatures, callers with call state and the tests that reach it', requirement: 'R-MCP-66', session: 'pyShop',
    when: { tool: 'get_change', args: { id: '$change:ship' } },
    then: { data: { kinds: [{ id: 'optional-param' }], tests: { found: ['test_ship'] },
      callers: unordered([{ label: 'checkout', callState: 'unchanged' }, { label: 'test_ship', callState: 'unchanged', test: true }]) } } },
  row('MCP-400', 'Python: Cls.m() and a property read on an untyped name are not resolved; a string and a comment are no call', 'R-MCP-61', 'pyShop',
    'callers_of', py(PM, 'def empty', 'empty'), callersAre([], [...SYN, 'unresolved-receivers'])),
  row('MCP-401', 'Python: self.m() in an overriding class reaches that class, not the base', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'class Deep(Mid)', 'reset', 1), callersAre([caller('Deep.again', PM, [DEEP + 5])], [...SYN, 'dispatch-not-followed'])),
  row('MCP-402', 'Python: a nested class has its own methods and self', 'R-MCP-60', 'pyShop',
    'callers_of', py(PM, 'class Inner', 'reset', 1), callersAre([caller('Deep.Inner.go', PM, [DEEP + 12])], SYN)),
  row('MCP-403', 'Python: a src/ layout: a re-export and `from . import mod` resolve', 'R-MCP-60', 'pyShop',
    'callers_of', py('src/lib/_core.py', 'def build_lib', 'build_lib'),
    callersAre([caller('use', 'src/lib/user.py', [5]), caller('test_lib', 'tests/test_lib.py', [5], true)], SYN)),
  row('MCP-404', 'Python: pkg.sub.f() through `from . import sub` under TYPE_CHECKING in __init__', 'R-MCP-60', 'pyShop',
    'callers_of', py('src/lib/fields.py', 'def field', 'field'), callersAre([caller('test_lib', 'tests/test_lib.py', [5], true)], SYN)),
];

module.exports = { repo: PY, session: 'pyShop', rows };
