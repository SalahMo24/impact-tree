// @ts-check
'use strict';
// Go through the MCP server, headless (SPEC.md R-MCP-60 to R-MCP-66): the fixture
// repository and its rows. Row format: ../scenarios.js; helpers: ./rows.js.

const { unordered, ABSENT } = require('../../harness/expect');
const { lineOf } = require('../repos');
const { row, kindsRow, caller, callersAre, locIn, SYN } = require('./rows');

const GO_PRICE_BASE = `package pricing

// Total sums a basket. Total( in a comment is not a call.
func Total(items []Item) float64 {
	sum := 0.0
	for _, it := range items {
		sum += it.Price
	}
	return sum
}

func Fee(rate float64) float64 { return rate }

func Scale(x float64) float64 { return x }

func Cut(a, b float64) float64 { return a - b }

func Join(parts ...string) string { return "" }

func Rename(old float64) float64 { return old }

func Count() int { return 1 }

func Parse(s string) (int, error) { return 0, nil }

func NewCart() *Cart { return &Cart{} }

type Cart struct{ Base; last *Item }

type Base struct{}

func (b Base) Reset() {}

func (c Cart) Add(i Item) {}

func (c Cart) Flip() { c.Add(Item{}) }

func (c *Cart) Touch() { c.last.Run(); c.Reset() }

var defaultCart = &Cart{}

func Peek() { defaultCart.last.Run() }

func (c Cart) Size() (n int) { return 0 }

func Pick[T any](x T) T { return x }

func Opts(a, b int) (n int, err error) { return 0, nil }

func Blank(_ string, _ int, c bool) error { return nil }

func Anon(int, []string) {}

func Tag(v struct{ A int \`json:"a}"\` }) int { return 0 }

func archSum(p []byte) uint32

func Größe(名前 string) int { return 1 }

func Lock(path string) (f *os.File, unlock func(), err error) { return }

func Watch(c <-chan error, m map[string][]*Item) {}

func Multi(a int, // first
	b string) (int, error) { return 0, nil }

type List[T any] struct{}

func (l *List[T]) Push(v T) {}

func Gone() {}

func OnDone(total float64) {}
`;
const GO_PRICE_HEAD = GO_PRICE_BASE
  .replace("sum += it.Price\n", "sum += it.Price * 1\n")
  .replace("Fee(rate float64)", "Fee(rate float64, floor float64)")
  .replace("Scale(x float64) float64 { return x }", "Scale(x int) float64 { return float64(x) }")
  .replace("Cut(a, b float64) float64 { return a - b }", "Cut(a float64) float64 { return a }")
  .replace("Join(parts ...string)", "Join(parts []string)")
  .replace("Rename(old float64) float64 { return old }", "Rename(renamed float64) float64 { return renamed }")
  .replace("Count() int {", "Count() int64 {")
  .replace("Parse(s string) (int, error) { return 0, nil }", "Parse(s string) (int64, error) { return 0, nil }")
  .replace("func (c Cart) Flip()", "func (c *Cart) Flip()")
  .replace("func Gone() {}", "func Fresh() {}")
  .replace("func (c Cart) Size() (n int)", "func (k Cart) Size() (count int)").replace("Pick[T any]", "Pick[T comparable]")
  .replace("Opts(a, b int)", "Opts(a, b int, o ...string)").replace("_ int, c bool", "_ int64, c bool").replace("Anon(int, []string)", "Anon(int, []int)")
  .replace("` }) int {", "` }) int64 {").replace("uint32", "uint64").replace("Größe(名前 string) int", "Größe(名前 string) int64")
  .replace("(f *os.File, unlock func(), err error)", "(f *os.File, err error)").replace("c <-chan error", "c chan error")
  .replace("// first", "// 1st").replace("func (l *List[T]) Push", "func (l List[T]) Push");
const GO_ITEM = `package pricing

type Item struct{ Price float64 }

func Register(f func(float64)) {}

func (i *Item) Run() {}
`;
const GO_ORDERS_SRC = `package orders

import (
	p "example.com/shop/pricing"
)

type Saver interface{ Save() }

func Create(items []p.Item) float64 {
	t := p.Total(items)
	p.Register(p.OnDone)
	c := p.NewCart()
	c.Add(items[0])
	c.Reset()
	var d p.Cart
	d.Flip()
	return t + p.Fee(1) + p.Scale(1) + p.Cut(1, 2) + p.Rename(2) + float64(p.Count())
}

func Shadow(items []p.Item) float64 {
	Total := func(x []p.Item) float64 { return 0 }
	return Total(items)
}

func Untyped(x interface{ Add(p.Item) }) {
	x.Add(p.Item{})
}

func Text() string {
	return "p.Total(items)"
}

type Store struct{}

func (s Store) Save() {}

type Closer interface{ Close() }

func (s Store) Close() {}

func Persist(sv Saver, st Store) {
	sv.Save()
	st.Save()
	st.Close()
}
`;
const GO_FORMS = `package orders

import (
	. "example.com/shop/pricing"
	other "example.com/elsewhere/pricing"
	p "example.com/shop/pricing"
)

func Forms(a *p.Cart) {
	a.Add(p.Item{})
	var b p.Cart
	b.Add(p.Item{})
	c := p.Cart{}
	c.Add(p.Item{})
	d := &p.Cart{}
	d.Add(p.Item{})
	p.NewCart().Add(p.Item{})
}

func Dotted() float64 { return Fee(3) }

func Foreign() float64 { return other.Fee(4) }

func ShadowParam(Fee func(float64) float64, p fake) float64 { p.Fee(6); return Fee(5) }
`;
const GO_MAIN = `package main

import "example.com/shop/orders"

func main() {
	orders.Create(nil)
}
`;
const GO_ROUTES = `package web

import (
	"net/http"

	"example.com/shop/orders"
)

func handleOrders(w http.ResponseWriter, r *http.Request) {
	orders.Create(nil)
}

func Routes(mux *http.ServeMux) {
	mux.HandleFunc("POST /orders", handleOrders)
}
`;
const GO_LINUX = `//go:build linux

package pricing

func platform() string { return "linux" }
`;
const GO_DARWIN = `//go:build darwin

package pricing

func platform() string { return "darwin" }

func Label() string { return platform() }
`;
const GO_EXT_TEST =`package pricing_test

import (
	"testing"

	"example.com/shop/pricing"
)

func TestTotal(t *testing.T) {
	pricing.Total(nil)
}
`;
const GO_GEN_PB = `package pricing

func FromProto() float64 { return Total(nil) }
`;
const GO_GEN_HEAD_BASE = `// Code generated by mockgen. DO NOT EDIT.

package pricing

func Mocked() float64 { return 1 }
`;
const GO_VENDOR = `package lib

func Total() {}

func Vendored() {}
`;
/** Files that differ only in how a generated-code marker is written: [name, text before `package`, label, marker after the package clause?]. */
/** @type {[string, string, string, boolean?][]} */
const GEN = [['a.pb.gw.go', '', 'G1'], ['zz_generated.deepcopy.go', '', 'G2'], ['types_gen.go', '', 'G3'], ['mock_generated.go', '', 'G4'],
  ['generator.go', '', 'N1'], ['stringer.go', '// Copyright 2024\n\n// Code generated by stringer; DO NOT EDIT.\n', 'G5'],
  ['crlf.go', '// Code generated by x. DO NOT EDIT.\r\n\r\n', 'G6'], ['lower.go', '// code generated by x. DO NOT EDIT.\n', 'N2'],
  ['soft.go', '// Code generated by x. Do not edit.\n', 'N3'], ['late.go', '// Code generated by hand. DO NOT EDIT.\n', 'N4', true]];
const genText = (/** @type {string} */ head, /** @type {string} */ label, /** @type {number} */ n, after = false) => `${after ? '' : head}package pricing\n\n${after ? head : ''}func ${label}() int { return ${n} }\n`;

/** Go: a module with an aliased import, a `main` package, an HTTP route, build-tag variants, an external test package. */
const GO = {
  base: {
    'go.mod': 'module example.com/shop\n\ngo 1.22\n', 'pricing/price.go': GO_PRICE_BASE, 'pricing/item.go': GO_ITEM, 'orders/orders.go': GO_ORDERS_SRC, 'orders/forms.go': GO_FORMS,
    'pricing/test.go': 'package pricing\n\nfunc Plain() { Cut(1, 2) }\n', 'pricing/testing.go': 'package pricing\n\nfunc Plain2() { Cut(1, 2) }\n',
    'cmd/shop/main.go': GO_MAIN, 'scripts/seed/main.go': GO_MAIN, 'web/routes.go': GO_ROUTES, 'pricing/price_test.go': GO_EXT_TEST, 'pricing/price.pb.go': GO_GEN_PB,
    'pricing/mock.go': GO_GEN_HEAD_BASE, 'pricing/platform_linux.go': GO_LINUX, 'pricing/platform_darwin.go': GO_DARWIN,
    ...Object.fromEntries(GEN.map(([f, h, l, a]) => [`pricing/${f}`, genText(h, l, 1, a)])),
    'vendor/example.com/lib/lib.go': GO_VENDOR, 'pricing/testdata/fixture.go': 'package fixture\n\nfunc Fixture() {}\n',
  },
  change: {
    'pricing/price.go': GO_PRICE_HEAD, 'pricing/price.pb.go': GO_GEN_PB.replace('Total(nil)', 'Total(nil) + 1'),
    'pricing/mock.go': GO_GEN_HEAD_BASE.replace('return 1', 'return 2'), 'vendor/example.com/lib/lib.go': GO_VENDOR.replace(/\{\}/g, '{ _ = 1 }'), 'pricing/testdata/fixture.go': 'package fixture\n\nfunc Fixture() { _ = 1 }\n',
    ...Object.fromEntries(GEN.map(([f, h, l, a]) => [`pricing/${f}`, genText(h, l, 2, a)])),
  },
  typescript: false,
};

const go = locIn(GO);
const GP = 'pricing/price.go';
const GO_ORDERS = 'orders/orders.go';
const GO_FORMS_F = 'orders/forms.go';
const linesOf = (/** @type {string} */ text, /** @type {string} */ needle) => text.split('\n').flatMap((l, i) => (l.includes(needle) ? [i + 1] : []));

/** @type {import('../scenarios').Row[]} */
const rows = [
  row('MCP-100', 'Go: callers through an aliased import, an external test package and a generated file; a shadowing local, a string, a comment, testdata and vendor are not callers', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func Total', 'Total'),
    callersAre([caller('Create', GO_ORDERS, [10]), caller('FromProto', 'pricing/price.pb.go', [3]), caller('TestTotal', 'pricing/price_test.go', [10], true)], SYN)),
  row('MCP-101', 'Go: a method on a constructor result is a caller; the same call on an untyped receiver is counted, not listed', 'R-MCP-61', 'goShop',
    'callers_of', go(GP, 'func (c Cart) Add', 'Add'), callersAre([caller('Create', GO_ORDERS, [13]), caller('(*Cart).Flip', GP, [lineOf(GO.change[GP], 'c.Add(Item{})')]), caller('Forms', GO_FORMS_F, linesOf(GO_FORMS, '.Add('))], [...SYN, 'unresolved-receivers'])),
  row('MCP-102', 'Go: a method promoted from an embedded struct is called through the outer type', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func (b Base) Reset', 'Reset'), callersAre([caller('Create', GO_ORDERS, [14]), caller('(*Cart).Touch', GP, [lineOf(GO.change[GP], 'c.Reset()')])], SYN)),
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
    Size: ABSENT, Pick: ['type-changed'], Opts: ['optional-param'], Blank: ['type-changed'], Anon: ['type-changed'], Tag: ['return-changed'], archSum: ['return-changed'],
    Größe: ['return-changed'], Lock: ['return-changed'], Watch: ['type-changed'], Multi: ['body'], '(List[T]).Push': ['type-changed'],
    G1: ABSENT, G2: ABSENT, G3: ABSENT, G4: ABSENT, G5: ABSENT, G6: ABSENT, N1: ['body'], N2: ['body'], N3: ['body'], N4: ['body'], Vendored: ABSENT, Fixture: ABSENT,
    Count: ['return-changed'], Parse: ['return-changed'], '(*Cart).Flip': ['type-changed'], Fresh: ['body'], Gone: ['deleted'], NewCart: ABSENT, FromProto: ABSENT, Mocked: ABSENT }),
  row('MCP-300', 'Go: a call through a dot-import counts; another module\'s package of the same name, a parameter named like the function and one named like the import do not', 'R-MCP-60', 'goShop',
    'callers_of', go(GP, 'func Fee', 'Fee'), callersAre([caller('Create', GO_ORDERS, [lineOf(GO.base[GO_ORDERS], 'p.Fee(1)')]), caller('Dotted', GO_FORMS_F, linesOf(GO_FORMS, 'Fee(3)'))], SYN)),
  row('MCP-301', 'Go: methods are reached through a field, an embedded field and a package variable', 'R-MCP-60', 'goShop',
    'callers_of', go('pricing/item.go', 'func (i *Item) Run', 'Run'), callersAre([caller('(*Cart).Touch', GP, [lineOf(GO.change[GP], 'c.last.Run()')]), caller('Peek', GP, [lineOf(GO.change[GP], 'defaultCart.last.Run()')])], SYN)),
  row('MCP-302', 'Go: a file named test.go or testing.go is not a test', 'R-MCP-65', 'goShop',
    'callers_of', go(GP, 'func Cut', 'Cut'), callersAre([caller('Create', GO_ORDERS, [lineOf(GO.base[GO_ORDERS], 'p.Cut(1, 2)')]), caller('Plain', 'pricing/test.go', [3]), caller('Plain2', 'pricing/testing.go', [3])], SYN)),
  row('MCP-303', 'Go: each build-tag variant is matched by a call too', 'R-MCP-61', 'goShop',
    'callers_of', go('pricing/platform_darwin.go', 'func platform', 'platform'), callersAre([caller('Label', 'pricing/platform_darwin.go', [7])], [...SYN, 'ambiguous-match'])),
  row('MCP-304', 'Go: signatures drop a receiver name and result names and keep the type parameters', 'R-MCP-66', 'goShop',
    'get_change', { id: '$change:Pick' }, { data: { baseSig: '[T any] (x T) T', headSig: '[T comparable] (x T) T' } }),
  row('MCP-305', 'Go: a grouped parameter is expanded, a variadic keeps its dots, results lose their names', 'R-MCP-66', 'goShop',
    'get_change', { id: '$change:Opts' }, { data: { baseSig: '(a int, b int) (int, error)', headSig: '(a int, b int, o ...string) (int, error)' } }),
  row('MCP-306', 'Go: blank and unnamed parameters keep their place', 'R-MCP-66', 'goShop',
    'get_change', { id: '$change:Blank' }, { data: { baseSig: '(_ string, _ int, c bool) error', headSig: '(_ string, _ int64, c bool) error' } }),
  row('MCP-307', 'Go: a struct tag with a bracket and a declaration without a body do not break the header', 'R-MCP-66', 'goShop',
    'get_change', { id: '$change:archSum' }, { data: { baseSig: '(p []byte) uint32', headSig: '(p []byte) uint64' } }),
  { id: 'MCP-110', name: 'Go: get_change gives signatures, callers with call state and the tests that reach it', requirement: 'R-MCP-66', session: 'goShop',
    when: { tool: 'get_change', args: { id: '$change:Count' } },
    then: { data: { baseSig: '() int', headSig: '() int64', kinds: [{ id: 'return-changed' }], callers: [{ label: 'Create', callState: 'unchanged', test: false }], complete: false, reasonCodes: ['syntax-only'] } } },
];

module.exports = { repo: GO, session: 'goShop', rows };
