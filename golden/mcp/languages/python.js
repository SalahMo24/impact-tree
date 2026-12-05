// @ts-check
'use strict';
// Python through the MCP server, headless (SPEC.md R-MCP-60 to R-MCP-66): the fixture
// repository and its rows. Row format: ../scenarios.js; helpers: ./rows.js.

const { unordered, ABSENT } = require('../../harness/expect');
const { row, kindsRow, caller, callersAre, locIn, SYN } = require('./rows');

const PY_MODELS_BASE = `from typing import Optional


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

/** Python: a package with every import form, classes with a base, properties, a Flask route, tests and generated modules. */
const PY = {
  base: {
    'shop/__init__.py': '', 'shop/models.py': PY_MODELS_BASE, 'shop/service.py': PY_SERVICE, 'shop/app.py': PY_APP,
    'tests/test_models.py': PY_TEST, 'shop/conftest.py': PY_CONFTEST,
    'shop/sub/__init__.py': '', 'shop/sub/deep.py': 'from ..models import weigh\n\n\ndef deep():\n    return weigh(1)\n', 'shop/order_pb2.py': PY_PB2, '.venv/lib/site.py': 'def ship():\n    return 0\n',
  },
  change: { 'shop/models.py': PY_MODELS_HEAD, 'shop/order_pb2.py': PY_PB2.replace('return 1', 'return 2'), '.venv/lib/site.py': 'def ship():\n    return 1\n' },
  typescript: false,
};

const py = locIn(PY);
const PM = 'shop/models.py';
const PS = 'shop/service.py';

/** @type {import('../scenarios').Row[]} */
const rows = [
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
];

module.exports = { repo: PY, session: 'pyShop', rows };
