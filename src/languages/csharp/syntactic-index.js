// @ts-check
'use strict';
// C# callers without a language server (Part C, C8a, C8b): an index of a set of C# files, read from
// their text alone, implementing S1's `SyntacticIndex` contract (src/languages/types.js) for
// `createSyntacticResolver` (src/engine/resolver-syntactic.js). Shaped as Java's J8 index
// (../java/syntactic-index.js).
//
// Declarations: C3's outline (`csharpOutline`) keyed by `collectCsharpSymbols` exactly as the
// changed rows are (C-D6 keys), so a caller row expands in the tree; top-level statements are
// the outline's module symbol (its key the file's basename, its position the first
// statement's). Types with their base lists as written, type parameters, `partial` parts
// merged (both `partial`, one project, namespace, name and arity), `file` types visible in
// their file only; fields, properties (auto or not) and primary-constructor parameters with
// their types. A file's project is the nearest `.csproj` above it.
//
// Names. A file's namespaces are its `namespace` declarations (block and file-scoped). A simple
// type name resolves, in order: the enclosing types, their nested types and their bases'
// nested types; the `file` types of the file; each enclosing namespace, innermost first, with
// the `using` aliases and namespaces of its block; at the file's top level, its `using`
// aliases and namespaces, the project's `global using` ones and SDK implicit usings, and the
// nested types of `using static` types. One key declared in two projects is the file's own
// project's type. Two indexed types for one name is an ambiguity: not typed. A name that
// resolves to none of the indexed types is an outside type (the BCL, a package): its calls are
// not calls to an indexed declaration; a name the index cannot place (a nested name an indexed
// type does not declare, a member imported from an outside `using static` type) is unknown.
// `using static T` binds T's methods to bare calls and T's fields to names.
//
// A call resolves only where the receiver's type is written:
//   - `M(` bare: the innermost enclosing type whose hierarchy has a method `M`, then `using
//     static` types; a local function or a delegate-typed local, parameter or field is not a
//     call of a member;
//   - `x.M(` / `x?.M(` / `x!.M(`: x a local (`T x`, `T a, x`, `var x = new T(…)`, `var x = (T)e`,
//     `var x = e as T`, `is T x`, `case T x`, `T x =>`, `{ P: T x }`, `out T x`, `catch (T x)`,
//     `foreach (T x in`, `from T x in`; untyped: `var x` patterns, `from x`, `let x`, `into x`), a parameter, a
//     field, property or primary-constructor parameter (of the enclosing types and their bases),
//     `this`, `a.b` through member types, `a.GetB().M(` through the declared return type, a
//     cast `((T)e).M(`, `(e as T).M(`, `new T(…).M(`;
//   - `T.M(` static; `base.M(` from the bases up; `new T(…)`, `new T { … }`, target-typed
//     `new(…)` (where the type is written on the left: `T x = new(`, a field or property
//     initializer, `return new(` in a method of a declared return type), `: base(…)`,
//     `: this(…)` and a primary constructor's base call `: B(…)` reach constructors.
//   Methods are looked up through the base lists within the index (a class's own methods
//   before its bases'; nearest declaration of a parameter list wins). Overloads are matched by
//   argument count within each method's range (optional parameters, `params`); several that
//   match are each listed and the answer says so.
// A call whose receiver's type is not known (an untyped lambda parameter, `var x = F()`,
// `dynamic`, a type parameter, a member of an outside base, a call named as an indexed extension
// method on a receiver the extension rules above do not decide) is an unresolved call to its name
// (`unresolvedCallsTo`). An indexed method's name used anywhere without `(` (and not as the left
// side of a member access) is a method group (a value use). A type name a member inherited from
// an outside base may hide is not a receiver, and a type written as a receiver reaches static
// methods only. A name used under an inactive `#if` branch or in a file that was not indexed
// counts as an unresolved call to that name.
//
// Extension methods (C8b): `x.M(…)` with no instance `M` that takes it reaches the indexed
// extension methods in scope (enclosing namespaces, `using`, global usings, `using static`)
// whose `this` type the receiver's indexed type converts to, when the receiver's hierarchy stays
// in the index; on an outside receiver it stays unresolved (the outside type's own method of the
// name would win). `Ext.M(x)` is a static call.
//
// Dispatch (C8b, C-D5 (a)): an implementing method also lists the calls resolved to the
// interface members it implements (derived interfaces, implementation through a base class;
// parameters compared after generic substitution; not an explicit implementation or a hiding
// class's; a generic interface's call only when the receiver's written type arguments may be
// the implementation's), and an override the calls resolved to the base methods it overrides
// whose receiver may be its type (not `base.M(…)`): rows labelled `via` + `text` ("through
// IFoo"), a may-call; a row with a direct call too is unlabelled. Properties and indexers list
// reads, writes and element accesses on typed receivers, always incomplete.
//
// Completeness (the CLI's whole-repository index can answer complete; the preview never does):
// a method answers incomplete when it is virtual, abstract or an override, a member of an
// interface, implements a member of an interface or a base in the index (also those of indexed
// derived types; the calls through them are listed, labelled), belongs to a type with a base the
// index does not declare and is public and not static (C-D5: "may be called through `IBar`,
// which is not in the indexed files"; also a derived type's outside base), is an extension
// method of a generic type, is used as a method group, is generated or partial, sits in a
// project with Razor/XAML files, or a C# file could not be read; properties and indexers are
// always incomplete; operators are "not computed".
//
// Pure: reads only the `{ path, text }` pairs it is given. Budgets (CODING_STYLE §2):
// - files: bounded by its input (the CLI: `pickRepositoryFiles`, 3000 files / 64 MiB).
// - bytes per file: `MAX_FILE_BYTES` (1 MiB). A longer or unreadable text is not indexed,
//   counted in `skipped`, and the scope note says so.
// - receiver chains: `MAX_CHAIN_DEPTH` (32); type hierarchy walks: `MAX_HIERARCHY` (64).
// Caches (owner: the index, lifetime: the index's, which never changes; no invalidation):
// per-file tokens and bracket matches, per-use resolutions, per-definition locals, per-type
// hierarchies, unresolved counts by name.

const path = require('path');
const { lex, opensAttribute } = require('./lexer');
const { csharpOutlineParts } = require('./outline');

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_CHAIN_DEPTH = 32;
const MAX_HIERARCHY = 64;

// The SDK's implicit usings (`<ImplicitUsings>enable</ImplicitUsings>`): Microsoft.NET.Sdk's,
// plus Microsoft.NET.Sdk.Web's.
const IMPLICIT_USINGS = ['System', 'System.Collections.Generic', 'System.IO', 'System.Linq', 'System.Net.Http', 'System.Threading', 'System.Threading.Tasks'];
const WEB_IMPLICIT_USINGS = [...IMPLICIT_USINGS, 'System.Net.Http.Json', 'Microsoft.AspNetCore.Builder', 'Microsoft.AspNetCore.Hosting', 'Microsoft.AspNetCore.Http',
  'Microsoft.AspNetCore.Routing', 'Microsoft.Extensions.Configuration', 'Microsoft.Extensions.DependencyInjection', 'Microsoft.Extensions.Hosting', 'Microsoft.Extensions.Logging'];

const GENERATED_ATTRIBUTES = new Set(['GeneratedRegex', 'LoggerMessage', 'RelayCommand', 'ObservableProperty', 'JsonSerializable', 'LibraryImport', 'GeneratedCode']);
const KEYWORDS = new Set([
  'abstract', 'as', 'base', 'break', 'case', 'catch', 'checked', 'class', 'const', 'continue', 'default', 'delegate', 'do', 'else', 'enum',
  'event', 'explicit', 'extern', 'false', 'finally', 'fixed', 'for', 'foreach', 'goto', 'if', 'implicit', 'in', 'interface', 'internal', 'is',
  'lock', 'namespace', 'new', 'null', 'operator', 'out', 'override', 'params', 'private', 'protected', 'public', 'readonly', 'ref', 'return',
  'sealed', 'sizeof', 'stackalloc', 'static', 'struct', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'unchecked', 'unsafe', 'using',
  'virtual', 'volatile', 'while', 'await', 'nameof', 'yield', 'when', 'where', 'and', 'or', 'not', 'with', 'var', 'async', 'get', 'set', 'init',
  'global', 'record', 'value', 'select', 'from', 'let', 'orderby', 'group', 'join', 'into', 'on', 'equals', 'by', 'ascending', 'descending',
]);
const PREDEFINED = new Set(['bool', 'byte', 'sbyte', 'char', 'decimal', 'double', 'float', 'int', 'uint', 'long', 'ulong', 'short', 'ushort',
  'object', 'string', 'void', 'nint', 'nuint', 'dynamic']);
const NOT_TYPE_START = new Set([...KEYWORDS].filter((k) => k !== 'var' && k !== 'global'));
const MEMBER_MODIFIERS = new Set(['public', 'private', 'protected', 'internal', 'static', 'readonly', 'virtual', 'override', 'abstract', 'sealed',
  'extern', 'unsafe', 'new', 'async', 'partial', 'volatile', 'const', 'required', 'file', 'fixed', 'ref']);
const STATEMENT_START = new Set(['{', ';', '}', '(', ',', ']']);

/**
 * @typedef {import('./lexer').Token} Token
 * @typedef {{ name: string, start: number, end: number }} Space
 * @typedef {{ rel: string, file: string, project: string, text: string, toks: Token[], match: Int32Array, spaces: Space[],
 *   usings: Array<{ name: string, scope: Space|null }>, aliases: Map<string, Array<{ target: string, scope: Space|null }>>, statics: string[],
 *   fileTypes: Map<string, TypeRec>,
 *   parts: Array<{ start: number, end: number, type: TypeRec }>, defs: DefRec[], byPos: Map<number, DefRec>,
 *   baseCalls: Map<number, { type: TypeRec, open: number }>, ui: boolean, uses: Use[]|null, conditional: Array<[number, number]> }} FileRec
 * @typedef {{ key: string, simple: string, arity: number, ns: string, path: string[], kind: string, parts: FileRec[], namePos: number,
 *   project: string, partial: boolean, members: Set<string>,
 *   bases: Array<{ text: string, file: FileRec, at: number, written: string }>, typeParams: Set<string>, methods: Map<string, DefRec[]>, ctors: DefRec[],
 *   explicits: DefRec[], views: Map<TypeRec, Map<string, string>>|null, props: Map<string, DefRec[]>,
 *   fields: Map<string, { text: string, file: FileRec, at: number }|null>, outer: TypeRec|null, nested: Map<string, TypeRec>, sealed: boolean,
 *   isStatic: boolean, generated: boolean, hier: { types: TypeRec[], open: boolean, outside: string[] }|null }} TypeRec
 * @typedef {{ name: string, key: string, label: string, namePos: number, start: number, end: number, type: TypeRec|null, file: FileRec,
 *   min: number, max: number, member: string, mods: Set<string>, attributes: string[], returns: string|null,
 *   params: Array<{ name: string, type: string }>, paramKey: string, typeParams: Set<string>, inInterface: boolean, extension: boolean,
 *   explicit: string|null, locals: { vars: Map<string, string|null>, fns: Set<string> }|null }} DefRec
 * @typedef {{ name: string, pos: number, end: number, at: number, kind: 'call'|'new'|'ref'|'prop', argc: number, open: number, newKind?: string, targs?: number }} Use
 *   `prop`: a read or write of an indexed property's name (`x.P`, `P`), or an element access
 *   (`x[…]`, name `this`) where an indexer is indexed (C8b).
 * @typedef {DefRec[]|'unresolved'|null} Hit
 * @typedef {{ t: TypeRec } | { pre: string } | { ext: string } | null} ArgKind
 * @typedef {{ t: 'type', type: TypeRec, static: boolean, shadowable?: boolean, args?: string[] } | { t: 'ext', name?: string } | { t: 'unk' } | { t: 'ns', name: string }} Recv
 *   `ext`: an outside type; `name` its simple name (a predefined type's keyword) when written.
 *   `shadowable`: a type name that a member inherited from an outside base may hide.
 *   `args`: the receiver's type arguments as written (`normType`), `*` for a type parameter.
 */

/** @param {Token[]} toks @returns {Int32Array} */
function matchBrackets(toks) {
  const m = new Int32Array(toks.length).fill(-1);
  /** @type {number[]} */
  const stack = [];
  const pair = { ')': '(', ']': '[', '}': '{' };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind !== 'punct') continue;
    if (t.text === '(' || t.text === '[' || t.text === '{') stack.push(i);
    else if (t.text in pair) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (toks[stack[s]].text === pair[/** @type {')'|']'|'}'} */ (t.text)]) { m[i] = stack[s]; m[stack[s]] = i; stack.length = s; break; }
      }
    }
  }
  return m;
}

const isP = (/** @type {Token|undefined} */ t, /** @type {string} */ s) => !!t && t.kind === 'punct' && t.text === s;
const isIdent = (/** @type {Token|undefined} */ t) => !!t && t.kind === 'ident' && !KEYWORDS.has(t.text) && !PREDEFINED.has(t.text);
const bare = (/** @type {string} */ s) => (s.startsWith('@') ? s.slice(1) : s);

/**
 * Type arguments from `toks[i]` (`<`): the index after the closing `>` and the argument count,
 * or null when they do not close over type-like tokens.
 * @param {Token[]} toks @param {number} i @returns {{ end: number, count: number }|null}
 */
function typeArgs(toks, i) {
  let depth = 0;
  let count = 1;
  for (let j = i; j < toks.length && j < i + 80; j++) {
    const a = toks[j];
    if (isP(a, '<')) depth++;
    else if (isP(a, '>')) { if (--depth === 0) return { end: j + 1, count }; }
    else if (isP(a, ',')) { if (depth === 1) count++; }
    else if (!(a.kind === 'ident' || isP(a, '.') || isP(a, '?') || isP(a, '[') || isP(a, ']') || isP(a, '(') || isP(a, ')') || isP(a, '::'))) return null;
  }
  return null;
}

/**
 * A type as written from `toks[i]`: `global::A.B.C<X, Y>?[]`. `base` is the dotted name with
 * each segment's arity (`A.C`1`), `text` the same with `[]` when an array.
 * @param {Token[]} toks @param {number} i
 * @returns {{ base: string, end: number, array: boolean, nullable: boolean, text: string }|null}
 */
function readType(toks, i) {
  let j = i;
  if (toks[j] && toks[j].text === 'global' && isP(toks[j + 1], '::')) j += 2;
  const t = toks[j];
  if (!t || t.kind !== 'ident' || (NOT_TYPE_START.has(t.text) && !PREDEFINED.has(t.text))) return null;
  /** @type {string[]} */
  const segs = [];
  for (;;) {
    const name = bare(toks[j].text);
    j++;
    let arity = 0;
    if (isP(toks[j], '<')) {
      const ta = typeArgs(toks, j);
      if (!ta) return null;
      arity = ta.count;
      j = ta.end;
    }
    segs.push(arity ? `${name}\`${arity}` : name);
    if ((isP(toks[j], '.') || isP(toks[j], '::')) && toks[j + 1] && toks[j + 1].kind === 'ident' && !NOT_TYPE_START.has(toks[j + 1].text)) { j++; continue; }
    break;
  }
  let nullable = false;
  let array = false;
  for (;;) {
    if (isP(toks[j], '?') && !(toks[j + 1] && (toks[j + 1].kind === 'lit' || isP(toks[j + 1], '(')))) { nullable = true; j++; continue; }
    if (isP(toks[j], '[')) {
      let k = j + 1;
      while (isP(toks[k], ',')) k++;
      if (isP(toks[k], ']')) { array = true; j = k + 1; continue; }
    }
    break;
  }
  const base = segs.join('.');
  return { base, end: j, array, nullable, text: base + (array ? '[]' : '') };
}

/**
 * Whether `toks[from..to)` is only a chain of names, member accesses and calls (`a.B(x).C()`,
 * `T.M()`, `new T().M()`): no operator at its own level.
 * @param {Token[]} toks @param {Int32Array} match @param {number} from @param {number} to
 */
function chainOnly(toks, match, from, to) {
  for (let k = from; k < to; k++) {
    const x = toks[k];
    if (isP(x, '(') && match[k] > k) { k = match[k]; continue; }
    if (isP(x, '<')) { const ta = typeArgs(toks, k); if (ta && ta.end <= to) { k = ta.end - 1; continue; } return false; }
    if (x.kind === 'ident' ? KEYWORDS.has(x.text) && x.text !== 'this' && x.text !== 'base' && x.text !== 'new' : !(isP(x, '.') || isP(x, '?.') || isP(x, '!'))) return false;
  }
  return true;
}

/** Whether `t`, after an expression, ends a local's initializer: `;`, or `,`/`)` of a list. @param {Token|undefined} t */
const endsInitializer = (t) => isP(t, ';') || isP(t, ',') || isP(t, ')');

/**
 * A type as written from `toks[from]` to `toks[end]` (exclusive), its type arguments kept
 * (`IRepo<User>?`): the receivers' text, so C8b can check generic arguments.
 * @param {Token[]} toks @param {number} from @param {number} end
 */
const writtenType = (toks, from, end) => toks.slice(from, end).map((x) => x.text).join('');

// Value types whose `?` is a different type (`Nullable<T>`); on other names `?` is an
// annotation only and two spellings are one type.
const VALUE_TYPES = new Set(['bool', 'byte', 'sbyte', 'char', 'decimal', 'double', 'float', 'int', 'uint', 'long', 'ulong', 'short', 'ushort',
  'nint', 'nuint', 'Guid', 'DateTime', 'DateTimeOffset', 'TimeSpan', 'CancellationToken']);
/** @type {Record<string, string>} */
const SYSTEM_ALIASES = { String: 'string', Object: 'object', Boolean: 'bool', Int32: 'int', Int64: 'long', Int16: 'short', Byte: 'byte',
  Double: 'double', Single: 'float', Decimal: 'decimal', Char: 'char', UInt32: 'uint', UInt64: 'ulong' };

/**
 * One spelling for a type as written in a signature or a base list, to compare two of them:
 * no namespaces, `global::`, spaces or `params`/`this`; `Nullable<T>` as `T?`, `System.String`
 * as `string`; `?` kept on value types only. `ref`/`out`/`in` stay, as a leading word.
 * @param {string} text
 */
function normType(text) {
  let s = text.replace(/^((params|scoped|this)\s+)+/, '').trim();
  const mod = /^(ref|out|in)\s+/.exec(s);
  if (mod) s = s.slice(mod[0].length);
  s = s.replace(/\s+/g, '').replace(/global::/g, '').replace(/@/g, '').replace(/(?:[A-Za-z_]\w*\.)+(?=[A-Za-z_])/g, '');
  s = s.replace(/\bNullable<([^<>]*)>/g, '$1?');
  s = s.replace(/[A-Za-z_]\w*/g, (w) => SYSTEM_ALIASES[w] || w);
  s = s.replace(/([A-Za-z_]\w*|>|\])\?/g, (m, w) => (VALUE_TYPES.has(w) ? m : w));
  return (mod ? `${mod[1]} ` : '') + s;
}

/**
 * The type arguments of a type as written (`IRepo<User, int>?` → `['User', 'int']`), of its
 * last segment; none when it has none. @param {string} text @returns {string[]}
 */
function writtenArgs(text) {
  let s = text.replace(/\s+/g, '');
  while (/(\?|\[,*\])$/.test(s)) s = s.replace(/(\?|\[,*\])$/, '');
  if (!s.endsWith('>')) return [];
  let depth = 0;
  let k = s.length - 1;
  for (; k >= 0; k--) { if (s[k] === '>') depth++; else if (s[k] === '<' && --depth === 0) break; }
  if (k < 0) return [];
  /** @type {string[]} */
  const out = [];
  let from = k + 1;
  depth = 0;
  for (let j = k + 1; j < s.length - 1; j++) {
    const c = s[j];
    if (c === '<' || c === '(' || c === '[') depth++;
    else if (c === '>' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(from, j)); from = j + 1; }
  }
  out.push(s.slice(from, s.length - 1));
  return out.filter(Boolean);
}

/** `text` with each name `sub` maps replaced. @param {string} text @param {Map<string, string>} sub */
const substType = (text, sub) => (sub.size ? text.replace(/[A-Za-z_]\w*/g, (w) => (sub.has(w) ? /** @type {string} */ (sub.get(w)) : w)) : text);

/** @param {string} s */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether two `normType` spellings may be one type: equal, or equal where one has `*` (a
 * type parameter left open, standing for any type).
 * @param {string} a @param {string} b
 */
function sameType(a, b) {
  if (a === b) return true;
  const wa = a.includes('*');
  const wb = b.includes('*');
  if (!wa && !wb) return false;
  if (wa && wb) return true;
  const [pat, other] = wa ? [a, b] : [b, a];
  return new RegExp(`^${pat.split('*').map(escapeRe).join('.+')}$`).test(other);
}

/** `Foo<1>` → `Foo`1`. @param {string} name */
const segOf = (name) => name.replace(/<(\d+)>$/, '`$1');

/**
 * The index of a set of C# files.
 * @param {Array<{ path: string, text: string }>} sources Repository-relative paths.
 * @param {{ root?: string, scope?: string, notIndexed?: number, partial?: boolean, implicitUsings?: string[],
 *   projects?: string[], projectUsings?: Record<string, string[]>, uiDirs?: string[],
 *   solutions?: string[][], projectRefs?: Record<string, string[]> }} [options]
 *   `root`: the repository's directory (answers name absolute files); `scope`: what was indexed,
 *   for the scope note; `notIndexed`: files left out by the caller's bound; `partial`: the
 *   preview (the files outside the pull request are not read, so no answer is complete);
 *   `implicitUsings`: namespaces every file imports; `projects`: the repository's `.csproj`
 *   paths (a file belongs to the nearest above it, `csharpProjectDir`; none given: every file
 *   is of one project); `projectUsings`: the SDK's implicit usings by project directory;
 *   `uiDirs`: project directories with `.razor`/`.cshtml`/`.xaml` files; `solutions`: per
 *   solution file (`.sln`, `.slnx`, `.slnf`), the project directories it lists; `projectRefs`:
 *   per project directory, the project directories its `ProjectReference`s name (both for the
 *   editor's cross-check and load check, `loadedWith`).
 */
function createCsharpSyntacticIndex(sources, {
  root = '', scope = 'the indexed files', notIndexed = 0, partial = false, implicitUsings = [], projects = [], projectUsings = {}, uiDirs = [],
  solutions = [], projectRefs = {},
} = {}) {
  const { collectCsharpSymbols, csharpProjectDir } = require('./provider');
  /** @type {Map<string, FileRec>} */
  const byFile = new Map();
  /**
   * Types by namespace-qualified key. Several under one key: types of different projects (or a
   * non-`partial` duplicate), told apart by the file's project (`typeAt`).
   * @type {Map<string, TypeRec[]>}
   */
  const typesByKey = new Map();
  /** @type {Set<string>} Every declared namespace and its prefixes. */
  const namespaces = new Set();
  /** @type {Map<string, Array<{ rec: FileRec, use: Use }>>} */
  const usesByName = new Map();
  /** @type {Set<string>} Names of indexed extension methods. */
  const extNames = new Set();
  /** @type {Map<string, DefRec[]>} Indexed extension methods (classic and extension-block members) by name. */
  const extByName = new Map();
  /** @type {Set<string>} Names of indexed methods: the names a method-group use is recorded for. */
  const methodNames = new Set();
  /** @type {Set<string>} Names of indexed properties (`this` for an indexer): the names a property use is recorded for. */
  const propNames = new Set();
  // `global using` directives (namespaces, aliases, `using static`) and the SDK's implicit
  // usings hold for the files of one project only: by project directory.
  /** @type {Map<string, { usings: Set<string>, aliases: Map<string, string>, statics: string[] }>} */
  const globalsByProject = new Map();
  /** @param {string} project */
  function globalsOf(project) {
    let g = globalsByProject.get(project);
    if (!g) {
      g = { usings: new Set([...implicitUsings, ...(projectUsings[project] || [])]), aliases: new Map(), statics: [] };
      globalsByProject.set(project, g);
    }
    return g;
  }
  /** @param {string} rel */
  function projectOf(rel) { return projects.length ? csharpProjectDir(rel, projects) : ''; }
  let skipped = 0;
  // Names written where the index does not read calls (B1, B2): code under an inactive `#if`
  // branch (blanked as Roslyn does with no symbols defined, yet compiled in other
  // configurations: `DEBUG`, a target framework) and files that were not indexed (over
  // `MAX_FILE_BYTES`, or the outline cannot read them). Each identifier there counts as an
  // unresolved use of its name: a lower bound on nothing, so an answer for that name is never
  // complete. `unreadSkipped`: skipped files without text, whose names are not known.
  /** @type {Map<string, number>} */
  const hiddenInIf = new Map();
  /** @type {Map<string, number>} */
  const hiddenInSkipped = new Map();
  let unreadSkipped = 0;

  for (const src of sources) {
    if (typeof src.text !== 'string') { skipped++; unreadSkipped++; continue; }
    const rec = src.text.length > MAX_FILE_BYTES ? null : parseFile(src.path, src.text);
    if (!rec) { skipped++; countNames(src.text, hiddenInSkipped); continue; }
    byFile.set(rec.file, rec);
  }
  for (const rec of byFile.values()) {
    rec.uses = recordUses(rec);
    for (const use of rec.uses) {
      const k = use.kind === 'new' ? `new ${use.name}` : use.kind === 'prop' ? `prop ${use.name}` : use.name;
      let list = usesByName.get(k);
      if (!list) { list = []; usesByName.set(k, list); }
      list.push({ rec, use });
    }
  }

  /** @param {string} text @param {Map<string, number>} into Counts each non-keyword identifier of `text` by name. */
  function countNames(text, into) {
    for (const m of text.matchAll(/@?([\p{L}_][\p{L}\p{N}_]*)/gu)) {
      const name = m[1];
      if (KEYWORDS.has(name) || PREDEFINED.has(name)) continue;
      into.set(name, (into.get(name) || 0) + 1);
    }
  }

  /** @param {string} text @param {string} active `activeText(text)` @returns {string} The inactive `#if` code of `text` only (the rest blanked). */
  function inactivePart(text, active) {
    let out = '';
    for (let i = 0; i < text.length; i++) out += active[i] === text[i] && !/\s/.test(text[i]) ? ' ' : text[i];
    return out;
  }


  /** @param {string} rel @param {string} text @returns {FileRec|null} */
  function parseFile(rel, text) {
    const base = path.posix.basename(rel);
    // One lexing pass per file: the outline's active text and tokens are reused here.
    const parts = csharpOutlineParts(text, { fileName: base });
    if (!parts) return null;
    const { symbols: outline, active } = parts;
    if (active !== text) countNames(inactivePart(text, active), hiddenInIf);
    /** @type {Token[]} */
    const toks = [];
    // The code of interpolation holes (`$"…{F(x)}…"`) is lexed after its literal, so calls
    // there are read; a hole's own literals may have holes in turn.
    /** @type {(t: Token) => void} */
    const take = (t) => {
      if (t.kind === 'directive') return;
      toks.push(t);
      for (const [a, b] of t.holes || []) {
        // A separator before each hole, so two holes never read as one declaration (`{a}{F(x)}`).
        toks.push({ kind: 'punct', text: '$hole', start: a, end: a });
        lex(active.slice(0, b), a, (x) => { take(x); });
      }
    };
    // The outline's tokens are `lex(active)`'s without directives, which it has read already.
    for (const t of parts.toks) take(t);
    /** @type {FileRec} */
    const rec = {
      rel, file: root ? path.join(root, rel) : rel, project: projectOf(rel), text: active, toks, match: matchBrackets(toks), spaces: [], usings: [], aliases: new Map(),
      statics: [], fileTypes: new Map(), parts: [], defs: [], byPos: new Map(), baseCalls: new Map(),
      ui: uiDirs.some((d) => d === '' || rel.startsWith(`${d}/`)), uses: null, conditional: conditionalSpans(active),
    };
    readNamespacesAndUsings(rec, outline);
    /** @type {(syms: any[], outer: TypeRec|null, pathSoFar: string[]) => void} */
    const walk = (syms, outer, pathSoFar) => {
      for (const s of syms) {
        if (![5, 10, 11, 23].includes(s.kind)) continue;
        const seg = segOf(s.name);
        const p = [...pathSoFar, seg];
        const t = typeRec(rec, s, seg, p, outer);
        rec.parts.push({ start: s.range.start, end: s.range.end, type: t });
        walk(s.children || [], t, p);
      }
    };
    walk(outline, null, []);
    for (const sym of collectCsharpSymbols(/** @type {any} */ (outline), text, { throws: false })) {
      const part = innermostPart(rec, sym.namePos);
      const owner = sym.csharpKind === 'top-level' ? null : part ? part.type : null;
      const sig = /** @type {any} */ (sym.sig);
      const sp = sig && Array.isArray(sig.params) ? sig.params : [];
      const params = sp.map((/** @type {any} */ pr) => ({ name: bare(String(pr.name)), type: String(pr.type) }));
      const rest = sp.some((/** @type {any} */ pr) => pr.rest);
      const required = sp.filter((/** @type {any} */ pr) => !pr.optional && !pr.rest).length;
      const decl = /** @type {any} */ (sym).explicitInterface;
      const isCtor = sym.isConstructor;
      /** @type {DefRec} */
      const d = {
        name: isCtor ? (owner ? owner.simple : sym.simpleName) : bare(sym.simpleName),
        key: sym.key, label: sym.label, namePos: sym.namePos, start: sym.start, end: sym.end, type: owner, file: rec,
        min: required, max: rest ? Infinity : params.length, member: /** @type {any} */ (sym).csharpKind,
        mods: new Set(/** @type {any} */ (sym).modifiers || []), attributes: sym.decorators || [], returns: sig ? sig.returns : null,
        params, paramKey: sym.key.includes('(') ? sym.key.slice(sym.key.indexOf('(')).replace(/#\d+$/, '') : '',
        typeParams: new Set(sig && sig.typeParameters ? String(sig.typeParameters).replace(/[<>]/g, '').split(',').map((x) => x.replace(/\b(in|out)\b/g, '').trim()).filter(Boolean) : []),
        inInterface: /** @type {any} */ (sym).inInterface, extension: /\(this /.test(sym.key), explicit: decl || null, locals: null,
      };
      if (/** @type {any} */ (sym).csharpKind === 'static-constructor') continue;
      rec.defs.push(d);
      rec.byPos.set(d.namePos, d);
      if (d.member === 'method') methodNames.add(d.name);
      if ((d.member === 'property' || d.member === 'indexer') && owner && !d.explicit) {
        propNames.add(d.name);
        const list = owner.props.get(d.name);
        if (list) list.push(d); else owner.props.set(d.name, [d]);
      }
      if (!owner) continue;
      if (d.member !== 'method' && !isCtor) owner.members.add(d.name);
      if (/** @type {any} */ (sym).csharpKind === 'primary-constructor') {
        owner.ctors.push(d);
        for (const pr of params) setField(owner, pr.name, pr.type, rec, d.namePos);
      } else if (isCtor) owner.ctors.push(d);
      else if (d.member === 'method' && d.explicit) owner.explicits.push(d);
      else if (d.member === 'method') {
        let list = owner.methods.get(d.name);
        if (!list) { list = []; owner.methods.set(d.name, list); }
        list.push(d);
        if (d.extension) {
          extNames.add(d.name);
          const list = extByName.get(d.name);
          if (list) list.push(d); else extByName.set(d.name, [d]);
        }
      }
      if (d.attributes.some((a) => GENERATED_ATTRIBUTES.has(a.replace(/Attribute$/, '')))) owner.generated = true;
    }
    return rec;
  }

  /**
   * Namespaces (block: `namespace A.B { … }`; file-scoped: `namespace A.B;` to the file's end)
   * and `using` directives outside every type and statement.
   * @param {FileRec} rec @param {any[]} outline
   */
  function readNamespacesAndUsings(rec, outline) {
    const { toks, match } = rec;
    const ranges = outline.map((s) => s.range);
    const inside = (/** @type {number} */ pos) => ranges.some((r) => r.start <= pos && pos < r.end);
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.kind !== 'ident' || inside(t.start)) continue;
      if (t.text === 'namespace') {
        let j = i + 1;
        /** @type {string[]} */
        const parts = [];
        while (toks[j] && toks[j].kind === 'ident') { parts.push(bare(toks[j].text)); j++; if (isP(toks[j], '.')) j++; else break; }
        if (!parts.length) continue;
        const end = isP(toks[j], '{') && match[j] > j ? toks[match[j]].end : rec.text.length;
        const outerNs = nsAt(rec, t.start);
        const name = outerNs ? `${outerNs}.${parts.join('.')}` : parts.join('.');
        rec.spaces.push({ name, start: t.start, end });
        for (let k = 1; k <= name.split('.').length; k++) namespaces.add(name.split('.').slice(0, k).join('.'));
        continue;
      }
      if (t.text !== 'using') continue;
      const isGlobal = toks[i - 1] && toks[i - 1].text === 'global' && !isP(toks[i - 2], '::');
      let j = i + 1;
      const isStatic = toks[j] && toks[j].text === 'static';
      if (isStatic) j++;
      if (isP(toks[j], '(')) continue;
      let alias = null;
      if (toks[j] && toks[j].kind === 'ident' && isP(toks[j + 1], '=')) { alias = bare(toks[j].text); j += 2; }
      const ty = readType(toks, j);
      if (!ty || !isP(toks[ty.end], ';')) continue;
      const name = ty.base.replace(/^global\./, '');
      // A `using` inside a namespace block holds in that block, before the file's (S7).
      const scope = spaceAt(rec, t.start);
      const g = isGlobal ? globalsOf(rec.project) : null;
      if (alias) {
        if (g) g.aliases.set(alias, name);
        else { const list = rec.aliases.get(alias) || []; list.push({ target: name, scope }); rec.aliases.set(alias, list); }
      } else if (isStatic) (g ? g.statics : rec.statics).push(name);
      else if (g) g.usings.add(name); else rec.usings.push({ name, scope });
      i = ty.end;
    }
  }

  /** @param {FileRec} rec @param {number} pos @returns {Space|null} The innermost namespace declaration holding `pos`. */
  function spaceAt(rec, pos) {
    /** @type {Space|null} */
    let best = null;
    for (const s of rec.spaces) if (s.start <= pos && pos < s.end && (!best || s.start >= best.start)) best = s;
    return best;
  }
  /** @param {FileRec} rec @param {number} pos @returns {string} The namespace at `pos`. */
  function nsAt(rec, pos) { const s = spaceAt(rec, pos); return s ? s.name : ''; }

  /**
   * The indexed type keyed `key` as seen from `rec` (S2): the one type of that key, else the one
   * in `rec`'s project; `'amb'` when that does not decide. @param {string} key @param {FileRec} rec
   * @returns {TypeRec|null|'amb'}
   */
  function typeAt(key, rec) {
    const list = typesByKey.get(key);
    if (!list) return null;
    if (list.length === 1) return list[0];
    const own = list.filter((t) => t.project === rec.project);
    return own.length === 1 ? own[0] : 'amb';
  }

  /** @param {TypeRec} t @param {string} name @param {string} text @param {FileRec} file @param {number} at */
  function setField(t, name, text, file, at) {
    const prev = t.fields.get(name);
    t.fields.set(name, prev === undefined || (prev && prev.text === text) ? { text, file, at } : null);
  }

  /**
   * One declaration part of a type, merged into the type of its namespace, path and arity.
   * @param {FileRec} rec @param {any} s @param {string} seg @param {string[]} p @param {TypeRec|null} outer @returns {TypeRec}
   */
  function typeRec(rec, s, seg, p, outer) {
    const { text, toks, match } = rec;
    const head = text.slice(s.range.start, s.selectionRange.start).replace(/\[[^\]]*\]/g, ' ');
    const word = (/\b(class|struct|interface|enum|record)\b(?:\s+(?:class|struct))?\s*$/.exec(head) || [])[1] || 'class';
    const ns = nsAt(rec, s.selectionRange.start);
    const isFile = /\bfile\b/.test(head);
    const isPartial = /\bpartial\b/.test(head);
    const key = `${ns ? `${ns}.` : ''}${p.join('.')}`;
    // Parts merge only when both are `partial`, of one project and one outer type (S2): two
    // projects' `App.Startup` are two types.
    /** @type {TypeRec|undefined} */
    let t = isFile || !isPartial ? undefined : (typesByKey.get(key) || []).find((x) => x.partial && x.project === rec.project && x.outer === outer);
    if (!t) {
      const [simple, ar] = seg.split('`');
      t = {
        key, simple, arity: Number(ar || 0), ns, path: p, kind: word, parts: [], namePos: s.selectionRange.start, bases: [],
        project: rec.project, partial: isPartial, members: new Set(),
        typeParams: new Set(), methods: new Map(), ctors: [], fields: new Map(), outer, nested: new Map(), sealed: false,
        isStatic: false, generated: false, hier: null, explicits: [], views: null, props: new Map(),
      };
      if (isFile) rec.fileTypes.set(seg, t);
      else { const list = typesByKey.get(key); if (list) list.push(t); else typesByKey.set(key, [t]); }
      if (outer) outer.nested.set(seg, t);
    }
    t.parts.push(rec);
    if (/\b(sealed|static)\b/.test(head) || word === 'struct' || /\brecord\s+struct\b/.test(head)) t.sealed = true;
    if (/\bstatic\b/.test(head)) t.isStatic = true;
    // The header after the name: type parameters, a primary constructor, the base list.
    let i = toks.findIndex((x) => x.start >= s.selectionRange.end);
    if (i < 0) return t;
    if (isP(toks[i], '<')) {
      const close = typeArgs(toks, i);
      for (let k = i + 1; close && k < close.end - 1; k++) if (toks[k].kind === 'ident' && !['in', 'out'].includes(toks[k].text)) t.typeParams.add(toks[k].text);
      if (close) i = close.end;
    }
    if (isP(toks[i], '(') && match[i] > i) i = match[i] + 1;
    if (isP(toks[i], ':')) {
      i++;
      for (;;) {
        const from = i;
        const ty = readType(toks, i);
        if (!ty) break;
        t.bases.push({ text: ty.base, file: rec, at: toks[i].start, written: writtenType(toks, i, ty.end) });
        i = ty.end;
        if (isP(toks[i], '(') && match[i] > i) { rec.baseCalls.set(lastNameTok(toks, from, ty.end).start, { type: t, open: i }); i = match[i] + 1; }
        if (!isP(toks[i], ',')) break;
        i++;
      }
    }
    if (word !== 'enum') readFields(rec, t, s);
    else readEnumMembers(rec, t, s);
    return t;
  }

  /**
   * Fields, events and properties of one part of a type: `T name;`, `T name = …`, `T Name { … }`,
   * `T Name => …`, at the body's level (bodies, nested types and initializers skipped).
   * @param {FileRec} rec @param {TypeRec} t @param {any} s
   */
  function readFields(rec, t, s) {
    const { toks, match } = rec;
    const open = toks.findIndex((x) => x.start >= s.selectionRange.end && isP(x, '{'));
    if (open < 0 || match[open] < 0 || toks[open].start >= s.range.end) return;
    const close = match[open];
    let i = open + 1;
    const nestedStarts = new Set((s.children || []).filter((/** @type {any} */ c) => [5, 10, 11, 23].includes(c.kind)).map((/** @type {any} */ c) => c.range.end));
    while (i < close) {
      // Attributes and modifiers.
      while (isP(toks[i], '[') && match[i] > i) i = match[i] + 1;
      while (toks[i] && toks[i].kind === 'ident' && (MEMBER_MODIFIERS.has(toks[i].text) || toks[i].text === 'event')) i++;
      const ty = readType(toks, i);
      if (ty && toks[ty.end] && toks[ty.end].kind === 'ident' && !KEYWORDS.has(toks[ty.end].text)) {
        const after = toks[ty.end + 1];
        if (after && ['; ', ';', '=', '{', '=>', ','].includes(after.text)) {
          const w = writtenType(toks, i, ty.end);
          setField(t, bare(toks[ty.end].text), w, rec, toks[ty.end].start);
          // `T a, b;`
          for (let k = ty.end + 1; isP(toks[k], ',') && toks[k + 1] && toks[k + 1].kind === 'ident'; k += 2) setField(t, bare(toks[k + 1].text), w, rec, toks[k + 1].start);
        }
      }
      // To the end of this member: a `;` at this level or a closing body brace.
      for (; i < close; i++) {
        const x = toks[i];
        if (isP(x, ';')) { i++; break; }
        if ((isP(x, '(') || isP(x, '[')) && match[i] > i) { i = match[i]; continue; }
        if (isP(x, '{') && match[i] > i) {
          i = match[i];
          const nx = toks[i + 1];
          if (nestedStarts.has(toks[i].end) || !(nx && (isP(nx, '=') || isP(nx, ';')))) { i++; break; }
        }
      }
    }
  }

  /**
   * An enum's members, as fields of the enum's own type.
   * @param {FileRec} rec @param {TypeRec} t @param {any} s
   */
  function readEnumMembers(rec, t, s) {
    const { toks, match } = rec;
    const open = toks.findIndex((x) => x.start >= s.selectionRange.end && isP(x, '{'));
    if (open < 0 || match[open] < 0) return;
    let expect = true;
    for (let i = open + 1; i < match[open]; i++) {
      const x = toks[i];
      if ((isP(x, '[') || isP(x, '(')) && match[i] > i) { i = match[i]; continue; }
      if (isP(x, ',')) { expect = true; continue; }
      if (expect && x.kind === 'ident') { setField(t, bare(x.text), t.simple, rec, x.start); expect = false; }
    }
  }

  /** @param {FileRec} rec @param {number} pos */
  function innermostPart(rec, pos) {
    /** @type {{ start: number, end: number, type: TypeRec }|null} */
    let best = null;
    for (const p of rec.parts) if (p.start <= pos && pos < p.end && (!best || p.start >= best.start)) best = p;
    return best;
  }
  /** @param {FileRec} rec @param {number} pos @returns {TypeRec|null} */
  const innermostType = (rec, pos) => { const p = innermostPart(rec, pos); return p ? p.type : null; };

  /** @param {FileRec} rec @param {number} pos @returns {DefRec|null} */
  function innermostDef(rec, pos) {
    /** @type {DefRec|null} */
    let best = null;
    for (const d of rec.defs) if (d.start <= pos && pos < d.end && (!best || d.start >= best.start)) best = d;
    return best;
  }

  /**
   * What each positional argument of a call is when that is plain from its tokens: `string`,
   * `char`, `number`, `bool` (a single literal), `new` (a `new T(…)` or `new T { … }`); null
   * otherwise. Null for a call with named arguments.
   * @param {FileRec} rec @param {Use} use @returns {ArgKind[]|null}
   */
  function argKinds(rec, use) {
    const { toks, match } = rec;
    if (use.open < 0 || match[use.open] < 0) return null;
    const close = match[use.open];
    /** @type {ArgKind[]} */
    const out = [];
    let first = use.open + 1;
    for (let j = use.open + 1; j <= close; j++) {
      const x = toks[j];
      if (j < close && (isP(x, '(') || isP(x, '[') || isP(x, '{')) && match[j] > j) { j = match[j]; continue; }
      if (j < close && !isP(x, ',')) continue;
      if (j === first) break;
      const from = first;
      first = j + 1;
      if (isP(toks[from + 1], ':') && toks[from].kind === 'ident') return null;
      if (toks[from].text === 'out' || toks[from].text === 'ref' || toks[from].text === 'in') { out.push(null); continue; }
      const a = toks[from];
      const single = j === from + 1;
      if (a.kind === 'lit' && single) out.push(/^[$@]*"/.test(a.text) ? { pre: 'string' } : /^'/.test(a.text) ? { pre: 'char' } : /^[0-9]/.test(a.text) ? { pre: 'number' } : null);
      else if ((a.text === 'true' || a.text === 'false') && single) out.push({ pre: 'bool' });
      else if (a.text === 'new' && !isP(toks[from + 1], '(') && !isP(toks[from + 1], '[')) {
        const ty = readType(toks, from + 1);
        const groupEnd = ty && (isP(toks[ty.end], '(') || isP(toks[ty.end], '{')) && match[ty.end] > ty.end ? match[ty.end] + 1 : -1;
        if (!ty || ty.array || groupEnd !== j) { out.push(null); continue; }
        const r = resolveTypeName(ty.base, rec, a.start, innermostType(rec, a.start), innermostDef(rec, a.start)?.typeParams);
        out.push(r && typeof r !== 'string' ? { t: r } : PREDEFINED.has(ty.base) ? { pre: ty.base } : r ? null : { ext: ty.base.replace(/`\d+/g, '').replace(/^.*\./, '') });
      } else if ((a.kind === 'ident' || isP(a, '(')) && j - 1 > from - 1 && chainOnly(toks, match, from, j)) {
        // A name, a member access or a call: its type when the index knows it.
        if (single && a.kind === 'ident') {
          const def = innermostDef(rec, a.start);
          const ty = def ? localsOf(def).vars.get(bare(a.text)) : undefined;
          if (typeof ty === 'string' && PREDEFINED.has(ty.replace(/\?$/, ''))) { out.push({ pre: ty.replace(/\?$/, '') }); continue; }
        }
        const r = recvAt(rec, j - 1, 1);
        out.push(r.t === 'type' && !r.static ? { t: r.type } : r.t === 'ext' && r.name ? (PREDEFINED.has(r.name) ? { pre: r.name } : { ext: r.name }) : null);
      } else out.push(null);
    }
    if (use.targs) /** @type {any} */ (out).targs = use.targs;
    return out;
  }

  /**
   * Whether an argument (`argKinds`) may convert to parameter `n` of `d`: false only when
   * plainly not — an indexed type whose bases (in the index) do not include the parameter's
   * indexed type, or that goes to a predefined type other than `object`; a literal or a
   * predefined-typed value to an indexed type or an unrelated predefined type.
   * @param {ArgKind} k @param {DefRec} d @param {number} n
   */
  function argFits(k, d, n) {
    if (!k) return true;
    const p = d.params[Math.min(n, d.params.length - 1)];
    if (!p) return true;
    if (d.max === Infinity && n >= d.params.length - 1) return true;
    const pt = p.type.replace(/^((this|ref|out|in|params|scoped)\s+)+/, '').replace(/\?$/, '');
    if (pt === 'object' || pt === 'dynamic' || /\[\]$/.test(pt)) return true;
    const predefined = PREDEFINED.has(pt);
    /** @type {TypeRec|null|'tp'|'amb'} */
    const pr = predefined ? null : resolveTypeName((readTypeText(pt) || pt), d.file, d.namePos, d.type, d.typeParams);
    if (pr === 'tp' || pr === 'amb') return true;
    if ('t' in k) {
      if (predefined) return false;
      const h = hierarchy(k.t);
      if (pr) return h.types.includes(pr);
      // An outside parameter type: only through an outside base of the argument's type.
      return h.outside.length > 0 || h.open;
    }
    if ('ext' in k) {
      if (pr) return false;
      if (predefined) return false;
      return true;
    }
    if (pr) return false;
    if (!predefined) return true;
    return predefinedConverts(k.pre, pt);
  }

  /**
   * C#'s implicit conversions between predefined types (identity, numeric widening; a numeric
   * literal to any numeric type). @param {string} from @param {string} to
   */
  function predefinedConverts(from, to) {
    if (from === to) return true;
    const RANK = { sbyte: 1, byte: 1, short: 2, ushort: 2, char: 2, int: 3, uint: 3, nint: 3, nuint: 3, long: 4, ulong: 4, float: 5, double: 6, decimal: 5 };
    const a = /** @type {Record<string, number>} */ (RANK)[from];
    const b = /** @type {Record<string, number>} */ (RANK)[to];
    if (from === 'number') return b !== undefined;
    if (a === undefined || b === undefined) return false;
    if (to === 'decimal') return a <= 4;
    if (from === 'decimal' || from === 'float' && to === 'decimal') return false;
    return b > a || (from === 'char' && (to === 'ushort' || to === 'int'));
  }

  /** @param {string} text A parameter type as the header parser gives it. @returns {string|null} `readType`'s `base` for it. */
  function readTypeText(text) {
    /** @type {Token[]} */
    const tt = [];
    lex(text, 0, (x) => { tt.push(x); });
    const ty = readType(tt, 0);
    return ty && ty.end === tt.length ? ty.text : null;
  }

  /** @param {FileRec} rec @param {number} open @returns {number} */
  function argCount(rec, open) {
    const { toks, match } = rec;
    const close = match[open];
    if (close < 0) return -1;
    if (close === open + 1) return 0;
    let n = 1;
    for (let j = open + 1; j < close; j++) {
      const x = toks[j];
      if (x.kind === 'punct' && (x.text === '(' || x.text === '[' || x.text === '{') && match[j] > j) { j = match[j]; continue; }
      if (isP(x, '<') && toks[j - 1] && toks[j - 1].kind === 'ident') {
        const ta = typeArgs(toks, j);
        if (ta && (isP(toks[ta.end], '(') || isP(toks[ta.end], '.') || isP(toks[ta.end], '>') || isP(toks[ta.end], ')') || isP(toks[ta.end], ',') || (toks[ta.end] && toks[ta.end].kind === 'ident'))) { j = ta.end - 1; continue; }
      }
      if (isP(x, ',')) n++;
    }
    return n;
  }

  /**
   * Whether the identifier at `toks[i]` (before `(` at `open`) declares a local function: a
   * type is written before it, or `>`/`?`/`]` of a type with a body after the parameters.
   * @param {Token[]} toks @param {Int32Array} match @param {number} i @param {number} open
   */
  function isDeclarationAt(toks, match, i, open) {
    const prev = toks[i - 1];
    if (!prev) return false;
    if (prev.kind === 'ident') return (!KEYWORDS.has(prev.text) || prev.text === 'var') && !isP(toks[i - 2], '.') ? !['new', 'return', 'await', 'throw', 'in', 'is', 'as', 'case', 'else', 'yield', 'out', 'ref', 'using', 'await', 'when', 'and', 'or', 'not', 'nameof', 'typeof', 'sizeof', 'default', 'checked', 'unchecked', 'lock', 'from', 'select', 'where'].includes(prev.text) : PREDEFINED.has(prev.text);
    if (isP(prev, '>') || isP(prev, ']') || isP(prev, '?')) {
      const close = match[open];
      const after = close >= 0 ? toks[close + 1] : undefined;
      return !!after && (isP(after, '{') || isP(after, '=>') || (after.kind === 'ident' && after.text === 'where'));
    }
    return false;
  }

  /**
   * Every call, constructor call and method-group use of a file, by token. Attribute lists,
   * `nameof(…)`, `typeof(…)` and declarations are skipped.
   * @param {FileRec} rec @returns {Use[]}
   */
  function recordUses(rec) {
    const { toks, match } = rec;
    /** @type {Use[]} */
    const uses = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.kind === 'punct') {
        if (t.text === '[' && match[i] > i && opensAttribute(toks, i)) { i = match[i]; continue; }
        // `x[…]`, `x?[…]`, `F()[…]`: an element access, when an indexer is indexed (not `T[]`).
        if (t.text === '[' && match[i] > i + 1 && propNames.has('this') && !isP(toks[i + 1], ',')) {
          const p = isP(toks[i - 1], '?') ? toks[i - 2] : toks[i - 1];
          if (p && !rec.byPos.has(p.start) && !(p.text === 'this' && toks[i - 2] && ((toks[i - 2].kind === 'ident' && !KEYWORDS.has(toks[i - 2].text)) || isP(toks[i - 2], '>') || isP(toks[i - 2], ']') || isP(toks[i - 2], '?') || isP(toks[i - 2], '.'))) && ((p.kind === 'ident' && (!KEYWORDS.has(p.text) || p.text === 'this' || p.text === 'base') && !PREDEFINED.has(p.text)) || isP(p, ')') || isP(p, ']'))) {
            uses.push({ name: 'this', pos: t.start, end: t.end, at: i, kind: 'prop', argc: argCount(rec, i), open: i });
          }
        }
        continue;
      }
      if (t.kind !== 'ident') continue;
      if ((t.text === 'nameof' || t.text === 'typeof' || t.text === 'sizeof') && isP(toks[i + 1], '(') && match[i + 1] > i) { i = match[i + 1]; continue; }
      if (t.text === 'new') {
        if (isP(toks[i + 1], '(')) {
          uses.push({ name: '<new()>', pos: t.start, end: t.end, at: i, kind: 'new', argc: argCount(rec, i + 1), open: i + 1, newKind: 'target' });
          continue;
        }
        const ty = readType(toks, i + 1);
        if (!ty || ty.array) continue;
        const nameTok = lastNameTok(toks, i + 1, ty.end);
        if (isP(toks[ty.end], '(')) {
          if (match[ty.end] < 0) continue;
          uses.push({ name: nameTok.text.replace(/^@/, ''), pos: nameTok.start, end: nameTok.end, at: i, kind: 'new', argc: argCount(rec, ty.end), open: ty.end });
        } else if (isP(toks[ty.end], '{')) {
          uses.push({ name: nameTok.text.replace(/^@/, ''), pos: nameTok.start, end: nameTok.end, at: i, kind: 'new', argc: 0, open: -1 });
        }
        i = ty.end - 1;
        continue;
      }
      const baseCall = rec.baseCalls.get(t.start);
      if (baseCall) {
        uses.push({ name: '<base>', pos: t.start, end: t.end, at: i, kind: 'new', argc: argCount(rec, baseCall.open), open: baseCall.open, newKind: 'primary-base' });
        continue;
      }
      // `: base(…)` / `: this(…)` constructor initializers.
      if ((t.text === 'base' || t.text === 'this') && isP(toks[i - 1], ':') && isP(toks[i + 1], '(')) {
        uses.push({ name: t.text === 'this' ? '<this>' : '<base>', pos: t.start, end: t.end, at: i, kind: 'new', argc: argCount(rec, i + 1), open: i + 1 });
        continue;
      }
      if (KEYWORDS.has(t.text) || PREDEFINED.has(t.text) || rec.byPos.has(t.start)) continue;
      let open = i + 1;
      let targs = 0;
      if (isP(toks[open], '<')) { const ta = typeArgs(toks, open); if (ta && isP(toks[ta.end], '(')) { open = ta.end; targs = ta.count; } }
      if (isP(toks[open], '(')) {
        if (isDeclarationAt(toks, match, i, open)) continue;
        uses.push({ name: bare(t.text), pos: t.start, end: t.end, at: i, kind: 'call', argc: argCount(rec, open), open, ...(targs ? { targs } : {}) });
        continue;
      }
      // A possible method group: any other use of an indexed method's name that is not called
      // and not the left side of a member access (`M.x`, `M::x`) — `return M;`, `h: M`,
      // `c ? M : null`, `{ M }`, `[M]`, `x += M`. What the name denotes is decided when it is
      // resolved (a local, a field or a property of that name is not the method).
      const name = bare(t.text);
      if (propNames.has(name) && !isP(toks[i - 1], '::')) uses.push({ name, pos: t.start, end: t.end, at: i, kind: 'prop', argc: -1, open: -1 });
      if (!methodNames.has(name)) continue;
      const nx = toks[open];
      if (nx && (isP(nx, '.') || isP(nx, '?.') || isP(nx, '::') || (isP(nx, '?') && isP(toks[open + 1], '[')))) continue;
      uses.push({ name, pos: t.start, end: t.end, at: i, kind: 'ref', argc: -1, open: -1 });
    }
    return uses;
  }

  /** @param {Token[]} toks @param {number} from @param {number} end @returns {Token} The last name segment of a type read from `from` to `end`. */
  function lastNameTok(toks, from, end) {
    let last = toks[from];
    for (let k = from; k < end; k++) {
      if (isP(toks[k], '<')) { const ta = typeArgs(toks, k); if (ta) { k = ta.end - 1; continue; } }
      if (toks[k].kind === 'ident' && toks[k].text !== 'global') last = toks[k];
    }
    return last;
  }

  // ---- types and members -----------------------------------------------------------------

  /**
   * The type a name written in `rec` denotes: an indexed type, null for an outside one, `'tp'`
   * for a type parameter, `'amb'` when indexed types may be meant but none is decided (two
   * imported under one name, two projects' types of one key, a nested name not found in an
   * indexed type, an alias to an indexed namespace's unknown type).
   * @param {string} text `readType`'s `base` (segments with arity) @param {FileRec} rec @param {number} pos
   * @param {TypeRec|null} enc @param {Set<string>} [tps] @returns {TypeRec|null|'tp'|'amb'}
   */
  function resolveTypeName(text, rec, pos, enc, tps) {
    const name = text.replace(/\[\]$/, '').replace(/^global\./, '');
    if (!name || PREDEFINED.has(name)) return null;
    const parts = name.split('.');
    const first = parts[0];
    if (parts.length === 1) {
      if (tps && tps.has(first)) return 'tp';
      for (let o = enc; o; o = o.outer) if (o.typeParams.has(first)) return 'tp';
    }
    const head = resolveSimple(first, rec, pos, enc);
    if (head === 'amb') return 'amb';
    if (head) {
      /** @type {TypeRec|null} */
      let x = head;
      for (const seg of parts.slice(1)) x = x && nestedIn(x, seg);
      if (x) return x;
    }
    if (parts.length > 1) {
      const alias = aliasVisible(rec, first, pos);
      const full = alias ? [alias.target, ...parts.slice(1)].join('.') : name;
      const direct = typeAt(full, rec);
      if (direct) return direct;
      for (let ns = alias ? (alias.scope ? alias.scope.name : '') : nsAt(rec, pos); ns; ns = parentNs(ns)) {
        const t = typeAt(`${ns}.${full}`, rec);
        if (t) return t;
      }
    }
    // An indexed type whose nested type is not found (an outside base's): not placed (S7).
    return head ? 'amb' : null;
  }

  /** @param {string} ns @returns {string} */
  function parentNs(ns) { return ns.includes('.') ? ns.slice(0, ns.lastIndexOf('.')) : ''; }

  /** @param {TypeRec} x @param {string} seg @returns {TypeRec|null} The nested type `seg` of `x` or of one of its indexed bases. */
  function nestedIn(x, seg) {
    const n = x.nested.get(seg);
    if (n) return n;
    for (const s of hierarchy(x).types.slice(1)) { const m = s.nested.get(seg); if (m) return m; }
    return null;
  }

  /**
   * The alias `name` declared at namespace level `level` ('' the file's top level, then the
   * project's `global using` aliases) and visible at `pos`.
   * @param {FileRec} rec @param {string} name @param {number} pos @param {string} level
   * @returns {{ target: string, scope: Space|null }|null}
   */
  function aliasAt(rec, name, pos, level) {
    for (const a of rec.aliases.get(name) || []) {
      if ((a.scope ? a.scope.name : '') === level && (!a.scope || (a.scope.start <= pos && pos < a.scope.end))) return a;
    }
    if (level !== '') return null;
    const g = globalsOf(rec.project).aliases.get(name);
    return g ? { target: g, scope: null } : null;
  }

  /** @param {FileRec} rec @param {string} name @param {number} pos The alias `name` visible at `pos`, innermost namespace first. */
  function aliasVisible(rec, name, pos) {
    for (let ns = nsAt(rec, pos); ; ns = parentNs(ns)) {
      const a = aliasAt(rec, name, pos, ns);
      if (a || !ns) return a;
    }
  }

  /**
   * The type an alias names: its target as written, else relative to the namespace it is
   * declared in. An alias to a namespace is no type (null); one whose namespace the index
   * declares but whose type it does not know is not placed (`'amb'`, S7); else outside.
   * @param {{ target: string, scope: Space|null }} a @param {FileRec} rec @returns {TypeRec|null|'amb'}
   */
  function aliasType(a, rec) {
    const prefixes = [''];
    for (let ns = a.scope ? a.scope.name : ''; ns; ns = parentNs(ns)) prefixes.splice(prefixes.length - 1, 0, `${ns}.`);
    for (const p of prefixes) { const t = typeAt(`${p}${a.target}`, rec); if (t) return t; }
    if (prefixes.some((p) => namespaces.has(`${p}${a.target}`))) return null;
    const nsPart = a.target.includes('.') ? a.target.slice(0, a.target.lastIndexOf('.')) : '';
    return nsPart && prefixes.some((p) => namespaces.has(`${p}${nsPart}`)) ? 'amb' : null;
  }

  /** @param {string} name @param {FileRec} rec @param {number} pos @param {TypeRec|null} enc @returns {TypeRec|null|'amb'} */
  function resolveSimple(name, rec, pos, enc) {
    for (let o = enc; o; o = o.outer) {
      if (`${o.simple}${o.arity ? `\`${o.arity}` : ''}` === name) return o;
      const n = nestedIn(o, name);
      if (n) return n;
    }
    const ft = rec.fileTypes.get(name);
    if (ft) return ft;
    // C#'s order: each enclosing namespace, innermost first, with the aliases and `using`
    // namespaces declared in its block; the file's top level last, with the project's global
    // usings and the nested types of `using static` types.
    for (let ns = nsAt(rec, pos); ; ns = parentNs(ns)) {
      const t = typeAt(ns ? `${ns}.${name}` : name, rec);
      if (t) return t;
      const alias = aliasAt(rec, name, pos, ns);
      if (alias) return aliasType(alias, rec);
      /** @type {Set<TypeRec>} */
      const found = new Set();
      let amb = false;
      /** @param {TypeRec|null|'amb'} r */
      const add = (r) => { if (r === 'amb') amb = true; else if (r) found.add(r); };
      for (const u of rec.usings) {
        if ((u.scope ? u.scope.name : '') !== ns || (u.scope && !(u.scope.start <= pos && pos < u.scope.end))) continue;
        // A block's `using X;` names X relative to its namespace first.
        let full = u.name;
        for (let o = ns; o; o = parentNs(o)) if (namespaces.has(`${o}.${u.name}`)) { full = `${o}.${u.name}`; break; }
        add(typeAt(`${full}.${name}`, rec));
      }
      if (!ns) {
        const g = globalsOf(rec.project);
        for (const u of g.usings) add(typeAt(`${u}.${name}`, rec));
        // `using static L.Outer;` imports `Outer`'s nested types too.
        for (const owner of [...rec.statics, ...g.statics]) { const o = typeAt(owner, rec); if (o && o !== 'amb') add(nestedIn(o, name)); }
      }
      if (amb || found.size > 1) return 'amb';
      if (found.size) return [...found][0];
      if (!ns) return null;
    }
  }

  /**
   * An outside base named `I` + capital + lower case (`IFoo`, not `IOException`, `IPAddress`)
   * is taken for an interface. @param {string} text
   */
  const looksLikeInterface = (text) => /^I[A-Z][a-z0-9]/.test(text.slice(text.lastIndexOf('.') + 1));

  /**
   * The type and its bases within the index, nearest first. `open`: a base class is written
   * but not indexed (an outside interface does not open a class's member lookup); `outside`:
   * every base not indexed, as written. Bound: `MAX_HIERARCHY` types.
   * @param {TypeRec} t @returns {{ types: TypeRec[], open: boolean, outside: string[] }}
   */
  function hierarchy(t) {
    if (t.hier) return t.hier;
    t.hier = { types: [t], open: false, outside: [] };
    /** @type {TypeRec[]} */
    const types = [];
    let open = false;
    /** @type {string[]} */
    const outside = [];
    const queue = [t];
    const seen = new Set();
    while (queue.length) {
      const x = /** @type {TypeRec} */ (queue.shift());
      if (seen.has(x)) continue;
      if (types.length >= MAX_HIERARCHY) { open = true; break; }
      seen.add(x);
      types.push(x);
      for (const [bi, b] of x.bases.entries()) {
        const r = resolveTypeName(b.text, b.file, b.at, x.outer, x.typeParams);
        if (r && r !== 'tp' && r !== 'amb') queue.push(r);
        else if (b.text !== 'object' && b.text !== 'Object') {
          outside.push(b.text.replace(/`\d+/g, ''));
          // Only a class's first base may be a class: a later one, or any base of a struct or
          // an interface, is an interface; the first is told by its name.
          const iface = bi > 0 || x.kind === 'struct' || x.kind === 'interface' || looksLikeInterface(b.text);
          if (r === 'amb' || !iface || t.kind === 'interface') open = true;
        }
      }
    }
    t.hier = { types, open, outside };
    return t.hier;
  }

  /** @param {DefRec} d @param {number} argc */
  const arityMatches = (d, argc) => argc < 0 || (argc >= d.min && argc <= d.max);

  /**
   * The methods named `name` a call with `argc` arguments may reach on `t`: the nearest type of
   * its hierarchy with an applicable method of the name (a class's own before its bases',
   * interfaces only for an interface receiver). `byName`: some method of that name exists.
   * `kinds`: what each argument is when written as a literal or `new T(` (`argKinds`); an
   * overload a literal cannot convert to is dropped when another one fits.
   * @param {TypeRec} t @param {string} name @param {number} argc @param {boolean} [skipSelf] @param {ArgKind[]|null} [kinds]
   */
  function lookup(t, name, argc, skipSelf = false, kinds = null) {
    const h = hierarchy(t);
    /** @type {Map<string, DefRec>} */
    const found = new Map();
    let byName = false;
    const targs = kinds ? /** @type {any} */ (kinds).targs || 0 : 0;
    // Arity matched, but every such overload plainly does not take the arguments: the call
    // goes elsewhere (an outside base, an extension, a conversion this does not read).
    let misfit = false;
    for (const x of skipSelf ? h.types.slice(1) : h.types) {
      if (x.kind === 'interface' && t.kind !== 'interface') continue;
      for (const d of x.methods.get(name) || []) {
        byName = true;
        // The nearest declaration of a parameter list wins; two of one type that differ only
        // in generic arguments (`Find(IList<A>)`, `Find(IList<B>)`, keys `#2`) are both kept.
        if (!arityMatches(d, argc) || [...found.values()].some((f) => f.paramKey === d.paramKey && f.type !== d.type)) continue;
        if (targs && d.typeParams.size !== targs) continue;
        // A generic method none of whose parameters names a type parameter cannot infer it: a
        // call without type arguments is not to it.
        if (!targs && argc >= 0 && d.typeParams.size && [...d.typeParams].some((tp) => !d.params.some((p) => new RegExp(`\\b${tp}\\b`).test(p.type)))) continue;
        if (kinds && !kinds.every((k, n) => argFits(k, d, n))) { misfit = true; continue; }
        found.set(d.key, d);
      }
      // Overload resolution stops at the most derived type with an applicable method.
      if (found.size && argc >= 0) break;
    }
    let defs = [...found.values()];
    if (defs.length > 1 && kinds) defs = mostSpecific(defs, kinds);
    // Several by arity and argument types: those the call fits without defaults or `params`
    // expansion first (C#'s tie-break when the parameter types do not decide).
    if (defs.length > 1 && argc >= 0) {
      const exact = defs.filter((d) => d.min === argc && d.max === argc);
      if (exact.length) defs = exact;
    }
    // A base chain that leaves the index: C# tries the most derived type's applicable methods
    // first, so an indexed method wins only when it surely takes the arguments; otherwise an
    // outside base's overload (`ControllerBase.Ok(object)`) may be the one called.
    if (defs.length && h.open && argc >= 0 && !defs.some((d) => surelyApplicable(d, kinds, argc))) return { defs: [], byName, open: true };
    return { defs, byName, open: h.open || t.generated || (misfit && !defs.length) };
  }

  /**
   * Whether `d` surely takes a call's arguments: no arguments, or each argument's type is
   * known and converts to its parameter's (an indexed base, the same or a widening predefined
   * type, the same outside type name, `object`, a bare type parameter).
   * @param {DefRec} d @param {ArgKind[]|null} kinds @param {number} argc
   */
  function surelyApplicable(d, kinds, argc) {
    if (argc === 0) return true;
    if (!kinds || kinds.length !== argc) return false;
    return kinds.every((k, n) => {
      if (!k) return false;
      const p = d.params[Math.min(n, d.params.length - 1)];
      if (!p) return false;
      const pt = p.type.replace(/^((this|ref|out|in|params|scoped)\s+)+/, '').replace(/\?$/, '');
      if (pt === 'object' || d.typeParams.has(pt)) return true;
      if ('pre' in k) return predefinedConverts(k.pre, pt);
      if ('ext' in k) return pt.replace(/<.*$/s, '').replace(/^.*\./, '') === k.ext;
      const pr = PREDEFINED.has(pt) ? null : resolveTypeName(readTypeText(pt) || pt, d.file, d.namePos, d.type, d.typeParams);
      return !!pr && typeof pr !== 'string' && hierarchy(k.t).types.includes(pr);
    });
  }

  /**
   * C#'s better function member, where the arguments' indexed types decide: the candidates
   * whose parameter types are nearest in each argument's hierarchy (all, when no one is
   * nearest on every argument).
   * @param {DefRec[]} defs @param {ArgKind[]} kinds @returns {DefRec[]}
   */
  function mostSpecific(defs, kinds) {
    /** @type {number[][]} */
    const ranks = defs.map((d) => kinds.map((k, n) => {
      if (!k) return 0;
      const p = d.params[Math.min(n, d.params.length - 1)];
      if (!p) return 0;
      const pt = p.type.replace(/^((this|ref|out|in|params|scoped)\s+)+/, '').replace(/\?$/, '');
      if ('t' in k) {
        const pr = PREDEFINED.has(pt) ? null : resolveTypeName(readTypeText(pt) || pt, d.file, d.namePos, d.type, d.typeParams);
        const at = pr && typeof pr !== 'string' ? hierarchy(k.t).types.indexOf(pr) : -1;
        return at < 0 ? 1000 : at;
      }
      if ('pre' in k) return pt === k.pre ? 0 : pt === 'object' ? 1000 : 10;
      if ('ext' in k) return pt.replace(/<.*$/s, '').replace(/^.*\./, '') === k.ext ? 0 : 1000;
      return 0;
    }));
    const best = defs.filter((_, a) => ranks.every((r) => r.every((v, n) => ranks[a][n] <= v)));
    return best.length ? best : defs;
  }

  /** @param {DefRec} d @returns {{ vars: Map<string, string|null>, fns: Set<string> }} */
  function localsOf(d) {
    if (d.locals) return d.locals;
    /** @type {Map<string, string|null>} */
    const vars = new Map();
    /** @type {Set<string>} */
    const fns = new Set();
    // Types are kept as written (generic arguments, `?`); two declarations of one name whose
    // types differ only there keep the type without them, others make the name untyped.
    const erase = (/** @type {string} */ ty) => (ty.startsWith('@') ? ty : readTypeText(ty) || ty);
    const set = (/** @type {string} */ n, /** @type {string|null} */ ty) => {
      const k = bare(n);
      if (!vars.has(k)) { vars.set(k, ty); return; }
      const prev = vars.get(k);
      if (prev !== ty) vars.set(k, prev && ty && erase(prev) === erase(ty) ? erase(ty) : null);
    };
    // Parameters keep their written type (`Foo?`, `IRepo<User>`, `global::N.Foo`; S8): the scan
    // below starts after the parameter list, so it never sets them again with another spelling.
    for (const p of d.params) set(p.name, p.type.replace(/^((this|ref|out|in|params|scoped)\s+)+/, ''));
    const { toks, match } = d.file;
    let i = 0;
    while (i < toks.length && toks[i].start < d.namePos) i++;
    if (d.params.length && toks[i] && toks[i].start === d.namePos) {
      let k = i + 1;
      if (isP(toks[k], '<')) { const ta = typeArgs(toks, k); if (ta) k = ta.end; }
      if ((isP(toks[k], '(') || isP(toks[k], '[')) && match[k] > k) i = match[k] + 1;
    }
    /**
     * A pattern's designation from `toks[k]` (S3): `T x`, `T { … } x`, `T ( … ) x`, `{ … } x`,
     * `var x` (untyped), `var (a, b)`; `ends`: the tokens that may follow the name (any but a
     * member access or a call when null). True when one was registered.
     * @param {number} k @param {Set<string>|null} ends
     */
    const designation = (k, ends) => {
      let j = k;
      /** @type {string|null} */
      let type = null;
      if (toks[j] && toks[j].text === 'var') {
        if (isP(toks[j + 1], '(') && match[j + 1] > j + 1) {
          for (let a = j + 2; a < match[j + 1]; a++) if (isIdent(toks[a]) && !isP(toks[a + 1], '.') && !isP(toks[a + 1], '(')) set(toks[a].text, null);
          return true;
        }
        j++;
      } else if (!isP(toks[j], '{') && !isP(toks[j], '(')) {
        const ty = readType(toks, j);
        if (!ty) return false;
        type = writtenType(toks, j, ty.end);
        j = ty.end;
      }
      if ((isP(toks[j], '{') || isP(toks[j], '(')) && match[j] > j) j = match[j] + 1;
      else if (j === k) return false;
      const nameTok = toks[j];
      const after = toks[j + 1];
      if (!isIdent(nameTok) || !after || (ends ? !ends.has(after.text) : isP(after, '.') || isP(after, '(') || isP(after, '?.'))) return false;
      set(nameTok.text, type);
      return true;
    };
    // A switch-expression arm (`T x =>`, `T x when`) and a property subpattern (`{ P: T x }`).
    const ARM_END = new Set(['=>', 'when']);
    const SUBPATTERN_END = new Set([',', '}', ')', '=>', 'when']);
    for (; i < toks.length && toks[i].start < d.end; i++) {
      const t = toks[i];
      const pv = toks[i - 1];
      if (pv && t.start !== d.namePos) {
        // `is T x`, `case T x`, `and T x`, `is var x`, `is { … } x`; `{ T x =>` / `, T x =>`; `P: T x`.
        const ends = pv.kind === 'ident' && (pv.text === 'is' || pv.text === 'case' || pv.text === 'and') ? null
          : isP(pv, '{') || isP(pv, ',') ? ARM_END : isP(pv, ':') ? SUBPATTERN_END : undefined;
        if (ends !== undefined && designation(i, ends)) continue;
      }
      // LINQ range variables: `from [T] x in`, `join [T] x in`, `let x =`, `into x`.
      if (t.kind === 'ident' && (t.text === 'from' || t.text === 'join')) {
        if (isIdent(toks[i + 1]) && toks[i + 2] && toks[i + 2].text === 'in') { set(toks[i + 1].text, null); continue; }
        const ty = readType(toks, i + 1);
        if (ty && isIdent(toks[ty.end]) && toks[ty.end + 1] && toks[ty.end + 1].text === 'in') { set(toks[ty.end].text, writtenType(toks, i + 1, ty.end)); continue; }
      }
      if (t.kind === 'ident' && ((t.text === 'let' && isP(toks[i + 2], '=')) || t.text === 'into') && isIdent(toks[i + 1])) { set(toks[i + 1].text, null); continue; }
      if (t.kind !== 'ident') {
        if (isP(t, '=>')) {
          const prev = toks[i - 1];
          const p2 = toks[i - 2];
          // `x =>` and `async x =>` / `static x =>`: an untyped lambda parameter (`T x =>` is a
          // switch arm's pattern, read above).
          if (isIdent(prev) && prev.start !== d.namePos && !isP(p2, '.') && !(p2 && p2.kind === 'ident' && p2.text !== 'async' && p2.text !== 'static')) set(prev.text, null);
          else if (isP(prev, ')') && match[i - 1] >= 0) {
            for (let j = match[i - 1] + 1; j < i - 1; j++) {
              if (isIdent(toks[j]) && (isP(toks[j + 1], ',') || j + 1 === i - 1) && (isP(toks[j - 1], ',') || isP(toks[j - 1], '('))) set(toks[j].text, null);
            }
          }
        }
        continue;
      }
      if (t.text === 'is' || t.text === 'as') continue;
      if (isIdent(t) && isP(toks[i + 1], '(') && isDeclarationAt(toks, match, i, i + 1) && t.start !== d.namePos) {
        fns.add(bare(t.text));
        continue;
      }
      const prev = toks[i - 1];
      // `:` too: a declaration after a `case …:` or a label.
      if (!prev || !(STATEMENT_START.has(prev.text) || isP(prev, ':') || ['out', 'using', 'const', 'ref', 'readonly', 'await', 'scoped'].includes(prev.text))) continue;
      if (NOT_TYPE_START.has(t.text) && t.text !== 'var') continue;
      if (t.text === 'var' && isP(toks[i + 1], '(')) {
        // `var (a, b) = …`: untyped.
        for (let j = i + 2; j < match[i + 1]; j++) if (isIdent(toks[j])) set(toks[j].text, null);
        continue;
      }
      const ty = readType(toks, i);
      if (!ty) continue;
      const nameTok = toks[ty.end];
      const after = toks[ty.end + 1];
      if (!nameTok || nameTok.kind !== 'ident' || KEYWORDS.has(nameTok.text) || !after || !['=', ';', ',', ')', 'in'].includes(after.text)) continue;
      if (ty.base === 'var') {
        const r = toks[ty.end + 2];
        let typed = null;
        // `var x = new T(…);` / `new T { … };` / `new T(…) { … };`: only when the `new` expression
        // is the whole initializer (`new T().Build()` is typed below, as a chain).
        if (after.text === '=' && r && r.text === 'new') {
          const nt = readType(toks, ty.end + 3);
          let e = nt && !nt.array && (isP(toks[nt.end], '(') || isP(toks[nt.end], '{')) && match[nt.end] > nt.end ? match[nt.end] + 1 : -1;
          if (e > 0 && isP(toks[e], '{') && isP(toks[nt ? nt.end : 0], '(') && match[e] > e) e = match[e] + 1;
          if (nt && e > 0 && endsInitializer(toks[e])) typed = writtenType(toks, ty.end + 3, nt.end);
        } else if (after.text === '=' && isP(r, '(')) {
          // `var x = (T)e;`: a cast when a name, a literal, `(`, `!` or `~` follows the `)`
          // (C#'s rule), and the operand is one token or a chain of names and calls to the `;`;
          // `var y = (x).M();` is a parenthesized expression.
          const ct = readType(toks, ty.end + 3);
          const close = match[ty.end + 2];
          const nx = toks[close + 1];
          const castable = nx && (nx.kind === 'ident' && nx.text !== 'as' && nx.text !== 'is' || nx.kind === 'lit' || isP(nx, '(') || isP(nx, '!') || isP(nx, '~'));
          let k = close + 1;
          for (; toks[k] && !isP(toks[k], ';') && k < close + 64; k++) if ((isP(toks[k], '(') || isP(toks[k], '[') || isP(toks[k], '{')) && match[k] > k) k = match[k];
          if (ct && isP(toks[ct.end], ')') && ct.end === close && castable && isP(toks[k], ';') && (k === close + 2 || chainOnly(toks, match, close + 1, k))) typed = writtenType(toks, ty.end + 3, ct.end);
        }
        if (after.text === '=' && typed === null) {
          // `var x = e as T;`
          let k = ty.end + 2;
          for (; toks[k] && !isP(toks[k], ';') && k < ty.end + 64; k++) if ((isP(toks[k], '(') || isP(toks[k], '{') || isP(toks[k], '[')) && match[k] > k) k = match[k];
          if (isP(toks[k], ';')) {
            for (let a = ty.end + 2; a < k; a++) {
              if (toks[a].text === 'as') { const at = readType(toks, a + 1); if (at && at.end === k) typed = writtenType(toks, a + 1, at.end); }
            }
            // `var x = a.B().C();`: typed later from the expression (a chain of names and calls).
            if (typed === null && k > ty.end + 2 && isP(toks[k - 1], ')') && chainOnly(toks, match, ty.end + 2, k)) typed = `@${k - 1}`;
            // `var x = await a.F(…)[.ConfigureAwait(…)];`: the awaited result of F.
            else if (typed === null && toks[ty.end + 2] && toks[ty.end + 2].text === 'await' && k > ty.end + 3 && isP(toks[k - 1], ')') && chainOnly(toks, match, ty.end + 3, k)) typed = `@await${k - 1}`;
          }
        }
        set(nameTok.text, typed);
      } else {
        const w = writtenType(toks, i, ty.end);
        set(nameTok.text, w);
        // `T a = …, b = …;` / `T a, b;`: the further declarators of a statement's declaration
        // (S3); not in a parameter list or a tuple (`(T a, b) = …`).
        const statement = ['{', ';', '}', ':', 'const', 'using'].includes(prev.text) || (isP(prev, '(') && !!toks[i - 2] && ['for', 'using', 'fixed'].includes(toks[i - 2].text));
        if (statement && (after.text === '=' || after.text === ',')) {
          for (let k = ty.end + 1; k < toks.length && k < ty.end + 400; k++) {
            const x = toks[k];
            if ((isP(x, '(') || isP(x, '[') || isP(x, '{')) && match[k] > k) { k = match[k]; continue; }
            if (isP(x, ';') || isP(x, ')') || isP(x, '}')) break;
            if (isP(x, ',') && isIdent(toks[k + 1]) && toks[k + 2] && ['=', ',', ';'].includes(toks[k + 2].text)) set(toks[k + 1].text, w);
          }
        }
      }
      i = ty.end;
    }
    d.locals = { vars, fns };
    return d.locals;
  }

  /** @param {TypeRec} t @param {string} name @returns {{ text: string, file: FileRec, at: number }|null|undefined} undefined: none; null: several types. */
  function fieldOf(t, name) {
    for (const x of hierarchy(t).types) if (x.fields.has(name)) return x.fields.get(name);
    return undefined;
  }

  /** @param {string} text @param {FileRec} file @param {number} at @param {TypeRec|null} enc @param {Set<string>} [tps] @returns {Recv} */
  function recvOfText(text, file, at, enc, tps) {
    const written = text;
    if (/[^\w.`]/.test(text)) text = readTypeText(text.replace(/^((this|ref|out|in|params|scoped)\s+)+/, '')) || text;
    text = text.replace(/\?$/, '');
    if (/\[\]$/.test(text)) return { t: 'ext' };
    if (text === 'dynamic') return { t: 'unk' };
    if (PREDEFINED.has(text)) return { t: 'ext', name: text };
    const r = resolveTypeName(text, file, at, enc, tps);
    if (r === 'tp' || r === 'amb') return { t: 'unk' };
    if (!r) return { t: 'ext', name: text.replace(/`\d+/g, '').replace(/^.*\./, '') };
    if (!r.typeParams.size) return { t: 'type', type: r, static: false };
    /** @param {string} a */
    const isTp = (a) => !!(tps && tps.has(a)) || (() => { for (let o = enc; o; o = o.outer) if (o.typeParams.has(a)) return true; return false; })();
    const args = writtenArgs(written).map((a) => { const n = normType(a); return isTp(n) ? '*' : n; });
    return { t: 'type', type: r, static: false, ...(args.length === r.typeParams.size ? { args } : {}) };
  }

  /** @param {FileRec} rec @param {number} end @param {number} depth @returns {Recv} The type of the receiver ending at token `end`. */
  function recvAt(rec, end, depth) {
    if (depth > MAX_CHAIN_DEPTH) return { t: 'unk' };
    let t = rec.toks[end];
    if (isP(t, '!')) { end--; t = rec.toks[end]; }
    if (!t) return { t: 'unk' };
    if (t.kind === 'lit') return /^[$@]*"/.test(t.text) ? { t: 'ext', name: 'string' } : { t: 'unk' };
    if (t.kind === 'ident') return recvOfName(rec, end, depth);
    if (isP(t, ')')) return recvOfParen(rec, end, depth);
    if (isP(t, '>')) {
      // `Foo<int>.M(`: a generic type's static call.
      let k = end;
      let depthA = 0;
      for (; k >= 0 && k > end - 80; k--) { if (isP(rec.toks[k], '>')) depthA++; else if (isP(rec.toks[k], '<') && --depthA === 0) break; }
      if (k > 0 && rec.toks[k - 1].kind === 'ident' && !isP(rec.toks[k - 2], '.')) {
        const ty = readType(rec.toks, k - 1);
        if (ty && ty.end === end + 1) {
          const enc = innermostType(rec, rec.toks[end].start);
          const r = resolveTypeName(ty.base, rec, rec.toks[end].start, enc);
          return r && r !== 'tp' && r !== 'amb' ? { t: 'type', type: r, static: true } : r ? { t: 'unk' } : { t: 'ext' };
        }
      }
    }
    return { t: 'unk' };
  }

  /** @param {FileRec} rec @param {number} end @param {number} depth @returns {Recv} */
  function recvOfName(rec, end, depth) {
    const { toks } = rec;
    const t = toks[end];
    const name = bare(t.text);
    const enc = innermostType(rec, t.start);
    const def = innermostDef(rec, t.start);
    const dotted = isP(toks[end - 1], '.') || isP(toks[end - 1], '?.');
    if (t.text === 'this' && !dotted) return enc ? { t: 'type', type: enc, static: false } : { t: 'unk' };
    if (t.text === 'base' && !dotted) return { t: 'unk' };
    if (PREDEFINED.has(t.text)) return { t: 'ext' };
    if (KEYWORDS.has(t.text) && t.text !== 'value') return { t: 'unk' };
    if (isP(toks[end - 1], '::')) return { t: 'ns', name };
    if (dotted) return memberOf(recvAt(rec, end - 2, depth + 1), name, rec, t.start);
    if (def) {
      const { vars } = localsOf(def);
      if (vars.has(name)) {
        const ty = vars.get(name);
        if (ty && ty.startsWith('@await')) return awaitedAt(rec, Number(ty.slice(6)), depth + 1);
        if (ty && ty.startsWith('@')) return recvAt(rec, Number(ty.slice(1)), depth + 1);
        return ty ? recvOfText(ty, rec, t.start, def.type || enc, def.typeParams) : { t: 'unk' };
      }
    }
    if (t.text === 'value') return { t: 'unk' };
    for (let o = enc; o; o = o.outer) {
      const f = fieldOf(o, name);
      if (f === null) return { t: 'unk' };
      if (f) { const owner = innermostType(f.file, f.at); return recvOfText(f.text, f.file, f.at, owner, undefined); }
    }
    const ty = resolveTypeName(name, rec, t.start, enc, def ? def.typeParams : undefined);
    if (ty === 'tp' || ty === 'amb') return { t: 'unk' };
    // A member inherited from an outside base hides a type of the same name found outside the
    // enclosing types (`User.IsInRole(…)` in a controller is `ControllerBase.User`): only a
    // static method of the type can be meant then (`onReceiver`), and no member of it.
    if (ty) return { t: 'type', type: ty, static: true, ...(memberTypeOf(enc, name) !== ty && enclosingOpen(enc) ? { shadowable: true } : {}) };
    if (enclosingOpen(enc)) return { t: 'unk' };
    // A member of an enclosing type this did not read as a field (a property of another form).
    for (let o = enc; o; o = o.outer) if (hierarchy(o).types.some((x) => x.members.has(name))) return { t: 'unk' };
    // A member imported by `using static` (S7): typed from an indexed type's field; not placed
    // when that type does not declare it readably or is not indexed.
    let outsideStatic = false;
    for (const owner of [...rec.statics, ...globalsOf(rec.project).statics]) {
      const o = typeAt(owner, rec);
      if (!o || o === 'amb') { outsideStatic = true; continue; }
      const f = fieldOf(o, name);
      if (f === null) return { t: 'unk' };
      if (f) return recvOfText(f.text, f.file, f.at, innermostType(f.file, f.at));
      if (hierarchy(o).types.some((x) => x.members.has(name)) || hierarchy(o).open) return { t: 'unk' };
    }
    if (outsideStatic) return { t: 'unk' };
    const alias = aliasVisible(rec, name, t.start);
    if (alias) return { t: 'ns', name: alias.target };
    if (namespaces.has(name)) return { t: 'ns', name };
    // A namespace named relative to an enclosing one (`Naming.TV.X` inside `Emby.Server`).
    for (let ns = nsAt(rec, t.start); ns; ns = ns.includes('.') ? ns.slice(0, ns.lastIndexOf('.')) : '') {
      if (namespaces.has(`${ns}.${name}`)) return { t: 'ns', name: `${ns}.${name}` };
    }
    // A lowercase name not declared anywhere visible: something this cannot see.
    if (/^[a-z_]/.test(name)) return { t: 'unk' };
    return { t: 'ext' };
  }

  /** @param {TypeRec|null} enc @returns {boolean} Whether an enclosing type has a base class outside the index. */
  function enclosingOpen(enc) {
    for (let o = enc; o; o = o.outer) if (hierarchy(o).open) return true;
    return false;
  }

  /** @param {TypeRec|null} enc @param {string} name @returns {TypeRec|null} The type `name` denotes as a member of an enclosing type (itself, nested, a base's nested). */
  function memberTypeOf(enc, name) {
    for (let o = enc; o; o = o.outer) {
      if (o.simple === name && !o.arity) return o;
      const n = o.nested.get(name);
      if (n) return n;
      for (const s of hierarchy(o).types.slice(1)) { const m = s.nested.get(name); if (m) return m; }
    }
    return null;
  }

  /**
   * The awaited result of the call ending at `toks[end]` (`)`): its declared return type's
   * `Task<T>`/`ValueTask<T>` argument; a trailing `.ConfigureAwait(…)` is skipped.
   * @param {FileRec} rec @param {number} end @param {number} depth @returns {Recv}
   */
  function awaitedAt(rec, end, depth) {
    const { toks, match } = rec;
    let open = match[end];
    if (open > 2 && toks[open - 1].text === 'ConfigureAwait' && isP(toks[open - 2], '.') && isP(toks[open - 3], ')')) { end = open - 3; open = match[end]; }
    if (open < 0) return { t: 'unk' };
    const use = (rec.uses || []).find((u) => u.open === open && u.kind === 'call');
    if (!use) return { t: 'unk' };
    const hit = resolveUse(rec, use, depth + 1);
    if (!Array.isArray(hit) || !hit.length || new Set(hit.map((d) => String(d.returns))).size !== 1) return { t: 'unk' };
    const d = hit[0];
    const m = /^(?:System\.Threading\.Tasks\.)?(?:Task|ValueTask)<(.+)>$/s.exec(String(d.returns).trim());
    if (!m || !d.type || d.typeParams.has(m[1].replace(/\?$/, ''))) return { t: 'unk' };
    return recvOfText(m[1].trim(), d.file, d.namePos, d.type, d.typeParams);
  }

  /** @param {Recv} base @param {string} name @param {FileRec} rec @param {number} pos @returns {Recv} `base.name`. */
  function memberOf(base, name, rec, pos) {
    if (base.t === 'type' && base.shadowable) return { t: 'unk' };
    if (base.t === 'type') {
      const f = fieldOf(base.type, name);
      if (f === null) return { t: 'unk' };
      if (f) return recvOfText(f.text, f.file, f.at, innermostType(f.file, f.at));
      const n = nestedIn(base.type, name) || [...base.type.nested.entries()].find(([k]) => k.startsWith(`${name}\``))?.[1];
      if (n) return { t: 'type', type: n, static: true };
      return { t: 'unk' }; // a member this does not read (an auto-property of another form, an outside base's)
    }
    if (base.t === 'ns') {
      const full = `${base.name}.${name}`;
      const ty = typeAt(full, rec) || resolveTypeName(full, rec, pos, null);
      if (ty === 'amb') return { t: 'unk' };
      if (ty && typeof ty !== 'string') return { t: 'type', type: ty, static: true };
      return namespaces.has(full) ? { t: 'ns', name: full } : /^[A-Z]/.test(name) && !namespaces.has(base.name) ? { t: 'ext' } : namespaces.has(base.name) ? { t: 'ext' } : { t: 'unk' };
    }
    return base.t === 'ext' ? { t: 'unk' } : base; // a member of an outside type: its type is not known
  }

  /** @param {FileRec} rec @param {number} end @param {number} depth @returns {Recv} A receiver ending at `)`. */
  function recvOfParen(rec, end, depth) {
    const { toks, match } = rec;
    const open = match[end];
    if (open < 0) return { t: 'unk' };
    const pos = toks[end].start;
    const enc = innermostType(rec, pos);
    const def = innermostDef(rec, pos);
    const tps = def ? def.typeParams : undefined;
    const use = (rec.uses || []).find((u) => u.open === open);
    if (use && use.kind === 'new' && !use.newKind) {
      const ty = readType(toks, use.at + 1);
      if (!ty) return { t: 'unk' };
      const r = resolveTypeName(ty.base, rec, pos, enc, tps);
      return r && r !== 'tp' && r !== 'amb' ? { t: 'type', type: r, static: false } : r ? { t: 'unk' } : { t: 'ext' };
    }
    if (use && use.kind === 'call') {
      const hit = resolveUse(rec, use, depth + 1);
      if (hit === 'unresolved') return { t: 'unk' };
      if (!hit || !hit.length) return { t: 'unk' }; // an outside method: its return type is not known
      if (new Set(hit.map((d) => String(d.returns))).size !== 1) return { t: 'unk' };
      const d = hit[0];
      if (!d.returns || !d.type) return { t: 'unk' };
      if (d.typeParams.has(d.returns.replace(/\?$/, '')) && use.targs === 1) {
        const lt = isP(toks[use.at + 1], '<') ? use.at + 1 : -1;
        const ta = lt > 0 ? readType(toks, lt + 1) : null;
        return ta ? recvOfText(ta.text, rec, pos, enc, tps) : { t: 'unk' };
      }
      return recvOfText(d.returns.replace(/\?$/, ''), d.file, d.namePos, d.type, d.typeParams);
    }
    const before = toks[open - 1];
    if (before && (before.kind === 'ident' || isP(before, '>') || isP(before, ']'))) return { t: 'unk' };
    // `((T)e)` and `(e as T)`.
    if (isP(toks[open + 1], '(') && match[open + 1] > open + 1) {
      const inner = match[open + 1];
      const ty = readType(toks, open + 2);
      if (ty && ty.end === inner && inner + 1 < end) {
        if (ty.array) return { t: 'ext' };
        return recvOfText(ty.text, rec, pos, enc, tps);
      }
    }
    for (let k = open + 1; k < end; k++) {
      if ((isP(toks[k], '(') || isP(toks[k], '[') || isP(toks[k], '{')) && match[k] > k) { k = match[k]; continue; }
      if (toks[k].text === 'as') { const ty = readType(toks, k + 1); if (ty && ty.end === end) return recvOfText(ty.text, rec, pos, enc, tps); }
    }
    return end - 1 > open && open + 1 < end - 1 && !toks.slice(open + 1, end - 1).some((x) => x.kind === 'punct' && !['.', '?.', '(', ')', '!'].includes(x.text)) ? recvAt(rec, end - 1, depth + 1) : { t: 'unk' };
  }

  // Cache: each use's resolution (owner and lifetime: the index's).
  /** @type {Map<Use, Hit>} */
  const resolved = new Map();

  /** @param {FileRec} rec @param {Use} use @param {number} [depth] @returns {Hit} */
  function resolveUse(rec, use, depth = 0) {
    if (resolved.has(use)) return /** @type {Hit} */ (resolved.get(use));
    resolved.set(use, 'unresolved');
    const dot = isP(rec.toks[use.at - 1], '.') || isP(rec.toks[use.at - 1], '?.') ? use.at - 1 : -1;
    const hit = use.kind === 'new' ? resolveNew(rec, use)
      : use.kind === 'prop' ? resolveProp(rec, use, depth)
      : dot >= 0 ? resolveQualified(rec, use, dot, depth)
        : resolveBare(rec, use);
    resolved.set(use, hit);
    return hit;
  }

  /**
   * The type a target-typed `new(` creates: `T x = new(`, a field or property initializer, a
   * `return new(` in a member with a declared return type. Null when not written there.
   * @param {FileRec} rec @param {Use} use @returns {string|null}
   */
  function targetTypeOf(rec, use) {
    const { toks } = rec;
    const prev = toks[use.at - 1];
    if (isP(prev, '=') && toks[use.at - 2] && toks[use.at - 2].kind === 'ident') {
      const nameTok = toks[use.at - 2];
      // Walk back over the declared type.
      for (let k = use.at - 3; k >= 0 && k > use.at - 40; k--) {
        const ty = readType(toks, k);
        if (ty && ty.end === use.at - 2 && ty.base !== 'var') {
          const b = toks[k - 1];
          if (!b || STATEMENT_START.has(b.text) || MEMBER_MODIFIERS.has(b.text) || b.text === 'using') return ty.text;
        }
        if (!(toks[k].kind === 'ident' || ['.', '<', '>', ',', '?', '[', ']'].includes(toks[k].text))) break;
      }
      void nameTok;
      return null;
    }
    if (prev && prev.text === 'return') {
      const def = innermostDef(rec, use.pos);
      if (def && def.returns && def.member === 'method' && !/^(Task|ValueTask)\b/.test(def.returns) && !def.mods.has('async')) return def.returns;
    }
    return null;
  }

  /** @param {FileRec} rec @param {Use} use @returns {Hit} Constructors reached by `new`, `this(`, `base(`, a primary base call. */
  function resolveNew(rec, use) {
    const enc = innermostType(rec, use.pos);
    const def = innermostDef(rec, use.pos);
    /** @type {TypeRec|null|'tp'|'amb'} */
    let t;
    if (use.name === '<this>') t = enc;
    else if (use.name === '<base>') {
      const owner = use.newKind === 'primary-base' ? /** @type {any} */ (rec.baseCalls.get(use.pos)).type : enc;
      if (!owner || !owner.bases.length) return null;
      const b = owner.bases.find((/** @type {any} */ x) => x.at <= use.pos) || owner.bases[0];
      t = use.newKind === 'primary-base' ? resolveTypeName(b.text, b.file, b.at, owner.outer, owner.typeParams) : resolveTypeName(owner.bases[0].text, owner.bases[0].file, owner.bases[0].at, owner.outer, owner.typeParams);
      if (t && typeof t !== 'string' && t.kind === 'interface') return null;
    } else if (use.newKind === 'target') {
      const text = targetTypeOf(rec, use);
      if (!text) return 'unresolved';
      t = resolveTypeName(text.replace(/\?$/, ''), rec, use.pos, enc, def ? def.typeParams : undefined);
    } else {
      const ty = readType(rec.toks, use.at + 1);
      t = ty ? resolveTypeName(ty.base, rec, use.pos, enc, def ? def.typeParams : undefined) : null;
    }
    if (t === 'amb') return 'unresolved';
    if (!t || t === 'tp') return null;
    const kinds = use.open >= 0 ? argKinds(rec, use) : null;
    let defs = t.ctors.filter((d) => arityMatches(d, use.argc));
    if (kinds && defs.length) {
      const fit = defs.filter((d) => kinds.every((k, n) => argFits(k, d, n)));
      if (!fit.length) return 'unresolved';
      defs = fit.length > 1 ? mostSpecific(fit, kinds) : fit;
    }
    return defs.length ? defs : null;
  }

  /**
   * `x.M(…)` on a receiver: its type's methods, else the indexed extension methods in scope.
   * @param {Recv} recv @param {string} name @param {number} argc @param {ArgKind[]|null} [kinds]
   * @param {FileRec} [rec] @param {number} [pos] Where the call is (for the extensions in scope).
   * @returns {Hit}
   */
  function onReceiver(recv, name, argc, kinds = null, rec, pos) {
    if (recv.t === 'type') {
      const l = lookup(recv.type, name, argc, false, kinds);
      // A type written as the receiver calls static methods only: an instance method found
      // there means the name is something else (an inherited member, a property not read).
      if (l.defs.length) {
        if (recv.static && l.defs.some((d) => !d.mods.has('static'))) return 'unresolved';
        // An indexed extension method of the name may be the one called when the instance
        // method does not surely take the arguments (C# tries extensions only then).
        if (!recv.static && extNames.has(name) && argc > 0 && !l.defs.some((d) => surelyApplicable(d, kinds, argc))) {
          return rec && pos != null && extensionCall(recv, name, argc, kinds, rec, pos) === null ? l.defs : 'unresolved';
        }
        return l.defs;
      }
      if (l.open && !recv.static) return 'unresolved';
      if (!extNames.has(name)) return l.open ? 'unresolved' : null;
      return recv.static || !rec || pos == null ? 'unresolved' : extensionCall(recv, name, argc, kinds, rec, pos);
    }
    if (recv.t === 'ext') return !extNames.has(name) ? null : !rec || pos == null ? 'unresolved' : extensionCall(recv, name, argc, kinds, rec, pos);
    return recv.t === 'unk' ? 'unresolved' : null;
  }

  /** @param {DefRec} d @returns {{ text: string, offset: number }} An extension method's receiver type as written, and 1 when it is the first parameter. */
  function thisOf(d) {
    const p0 = d.params[0];
    if (p0 && /^this\s/.test(p0.type)) return { text: p0.type.replace(/^this\s+/, ''), offset: 1 };
    const m = /\(this ([^,)]+)/.exec(d.key);
    return { text: m ? m[1] : '?', offset: 0 };
  }

  /**
   * Whether the extension methods declared in namespace `ns` are in scope at `pos` of `rec`:
   * an enclosing namespace, one a visible `using` (or the project's global usings) imports.
   * `using static` imports a type's: `owner` (the declaring type's key).
   * @param {string} ns @param {string} owner @param {FileRec} rec @param {number} pos
   */
  function extInScope(ns, owner, rec, pos) {
    const here = nsAt(rec, pos);
    if (!ns || here === ns || here.startsWith(`${ns}.`)) return true;
    for (const u of rec.usings) {
      if (u.scope && !(u.scope.start <= pos && pos < u.scope.end)) continue;
      if (u.name === ns) return true;
      for (let o = u.scope ? u.scope.name : ''; o; o = parentNs(o)) if (`${o}.${u.name}` === ns) return true;
    }
    const g = globalsOf(rec.project);
    return g.usings.has(ns) || [...rec.statics, ...g.statics].some((x) => x === owner || x.endsWith(`.${owner}`) || owner.endsWith(`.${x}`));
  }

  /**
   * `x.M(…)` with no instance method `M` that takes it: the indexed extension methods named `M`
   * in scope whose receiver type `x`'s may convert to. Listed only on an indexed receiver whose
   * hierarchy stays in the index (an outside type's own instance method of the name would win,
   * and is not known). Unresolved when one may apply and that is not decided (a receiver or
   * `this` type not known or outside, a generic `this T`, candidates from several namespaces);
   * null when none does.
   * @param {Recv} recv @param {string} name @param {number} argc @param {ArgKind[]|null} kinds @param {FileRec} rec @param {number} pos
   * @returns {Hit}
   */
  function extensionCall(recv, name, argc, kinds, rec, pos) {
    /** @type {DefRec[]} */
    const yes = [];
    for (const d of extByName.get(name) || []) {
      if (!d.type) continue;
      const { text, offset } = thisOf(d);
      if (!arityMatches(d, argc + offset)) continue;
      if (!extInScope(d.type.ns, d.type.key, rec, pos)) continue;
      if (kinds && !kinds.every((k, n) => argFits(k, d, n + offset))) continue;
      const bare = text.replace(/^((ref|in|scoped)\s+)+/, '').replace(/\?$/, '');
      const base = (readTypeText(bare) || bare).replace(/\[\]$/, '');
      if (d.typeParams.has(base) || /\[/.test(bare)) return 'unresolved';
      const p = PREDEFINED.has(base) ? null : resolveTypeName(base, d.file, d.namePos, d.type, d.typeParams);
      if (p === 'tp' || p === 'amb') return 'unresolved';
      if (recv.t === 'type' && base === 'object') { yes.push(d); continue; }
      if (recv.t === 'type') {
        if (p) { if (hierarchy(recv.type).types.includes(p)) yes.push(d); continue; }
        // An outside `this` type: an indexed receiver reaches it only through an outside base.
        if (hierarchy(recv.type).outside.length || hierarchy(recv.type).open) return 'unresolved';
        continue;
      }
      // An outside receiver: an outside type never derives from an indexed one; for an outside
      // `this` type, its own instance method of the name may be the one called (a newer
      // framework's `Process.WaitForExitAsync(CancellationToken)`), which is not known here.
      if (recv.t === 'ext' && p) continue;
      return 'unresolved';
    }
    if (new Set(yes.map((d) => d.type && d.type.ns)).size > 1) return 'unresolved';
    return yes.length ? yes : null;
  }

  /** @param {FileRec} rec @param {Use} use @returns {Hit} Bare `M(`. */
  function resolveBare(rec, use) {
    const enc = innermostType(rec, use.pos);
    const def = innermostDef(rec, use.pos);
    if (def) {
      const { vars, fns } = localsOf(def);
      if (fns.has(use.name) || vars.has(use.name)) return null;
    }
    let open = false;
    for (let o = enc; o; o = o.outer) {
      if (o.fields.has(use.name)) return null;
      const l = lookup(o, use.name, use.argc, false, argKinds(rec, use));
      if (l.byName) return l.defs.length ? l.defs : l.open ? 'unresolved' : null;
      open = open || l.open;
    }
    let outsideStatic = false;
    for (const owner of [...rec.statics, ...globalsOf(rec.project).statics]) {
      const t = resolveTypeName(owner, rec, use.pos, null);
      if (!t || typeof t === 'string') { outsideStatic = true; continue; }
      const l = lookup(t, use.name, use.argc, false, argKinds(rec, use));
      if (l.defs.length) return l.defs;
    }
    return open || outsideStatic ? 'unresolved' : null;
  }

  /** @param {FileRec} rec @param {Use} use @param {number} dot @param {number} depth @returns {Hit} `base.M(` and `x.M(`. */
  function resolveQualified(rec, use, dot, depth) {
    const { toks } = rec;
    const r = toks[dot - 1];
    if (r && r.kind === 'ident' && r.text === 'base' && !isP(toks[dot - 2], '.')) {
      const enc = innermostType(rec, use.pos);
      if (!enc) return 'unresolved';
      const l = lookup(enc, use.name, use.argc, true, argKinds(rec, use));
      return l.defs.length ? l.defs : l.open ? 'unresolved' : null;
    }
    return onReceiver(recvAt(rec, dot - 1, depth), use.name, use.argc, argKinds(rec, use), rec, use.pos);
  }

  /**
   * The properties (or indexers, `name` `this`) named `name` a read or write on type `t` may
   * reach: the nearest type of its hierarchy declaring one; null when a field, an
   * auto-property or a method of the name comes first (not indexed symbols).
   * @param {TypeRec} t @param {string} name @param {number} argc @param {boolean} [skipSelf] @returns {Hit}
   */
  function lookupProp(t, name, argc, skipSelf = false) {
    const h = hierarchy(t);
    for (const x of skipSelf ? h.types.slice(1) : h.types) {
      if (x.kind === 'interface' && t.kind !== 'interface') continue;
      const ps = (x.props.get(name) || []).filter((d) => name !== 'this' || arityMatches(d, argc));
      if (ps.length) return ps;
      if (name !== 'this' && (x.fields.has(name) || x.methods.has(name))) return null;
    }
    return h.open ? 'unresolved' : null;
  }

  /**
   * Whether the name at `toks[at]` is written where a type or a declared name goes, not a
   * value: `T x`, `T? x`, `T[]`, `G<…>`, `as T`, `is T`, `new T`, `<T>`, `(T)x`, or the name
   * of a declarator after its type (`(int Type, …)`).
   * @param {Token[]} toks @param {number} at
   */
  function typeOrDeclarator(toks, at) {
    const prev = toks[at - 1];
    const next = toks[at + 1];
    const n2 = toks[at + 2];
    const word = (/** @type {Token|undefined} */ x) => !!x && x.kind === 'ident' && (!KEYWORDS.has(x.text) || x.text === 'var');
    if (word(next) && !['is', 'as', 'in', 'when', 'and', 'or', 'with', 'switch'].includes(next.text)) return true;
    // `T? x` (also `T? value`), `T?[]`, `G<T?>`, `(T?, U)`: a nullable type, not a read (`P?[i]`, `P ? a : b` are).
    const n3 = toks[at + 3];
    if (isP(next, '?') && n2 && ((n2.kind === 'ident' && !['null', 'true', 'false', 'new', 'this', 'base', 'default', 'await', 'throw', 'typeof', 'nameof', 'sizeof', 'checked', 'unchecked', 'stackalloc'].includes(n2.text))
      || (isP(n2, '[') && (isP(n3, ']') || isP(n3, ','))) || isP(n2, '>') || isP(n2, ',') || isP(n2, ')'))) return true;
    if (isP(next, '[') && (isP(n2, ']') || isP(n2, ','))) return true;
    if (isP(next, '<') && typeArgs(toks, at + 1)) return true;
    if (prev && prev.kind === 'ident' && ['as', 'is', 'new', 'typeof', 'case'].includes(prev.text)) return true;
    if (isP(prev, '<') || (isP(prev, ',') && isP(next, '>'))) return true;
    if (isP(prev, '(') && isP(next, ')') && toks[at + 2] && (word(toks[at + 2]) || isP(toks[at + 2], '('))) return true;
    if (prev && (word(prev) || isP(prev, '>') || isP(prev, ']') || isP(prev, '?')) && !isP(toks[at - 2], '.')) return true;
    return false;
  }

  /**
   * A property read or write (`x.P`, `P`, `base.P`) or an element access (`x[…]`): on a
   * receiver the index typed, as `x.M(`. A bare name is an enclosing type's member unless a
   * local of the name hides it; one assigned in an object initializer (`new T { P = … }`), a
   * named argument (`P: …`) or a property pattern is not followed (unresolved).
   * @param {FileRec} rec @param {Use} use @param {number} depth @returns {Hit}
   */
  function resolveProp(rec, use, depth) {
    const { toks } = rec;
    const isStatic = (/** @type {DefRec[]} */ ds) => ds.every((d) => d.mods.has('static'));
    /** @param {Recv} recv @returns {Hit} */
    const on = (recv) => {
      if (recv.t === 'type') {
        if (recv.shadowable) return 'unresolved';
        const hit = lookupProp(recv.type, use.name, use.argc);
        if (Array.isArray(hit) && recv.static !== isStatic(hit)) return 'unresolved';
        return hit;
      }
      return recv.t === 'unk' ? 'unresolved' : null;
    };
    if (use.name === 'this') {
      const end = isP(toks[use.at - 1], '?') ? use.at - 2 : use.at - 1;
      if (toks[end] && toks[end].text === 'base') { const enc = innermostType(rec, use.pos); return enc ? lookupProp(enc, 'this', use.argc, true) : 'unresolved'; }
      return on(recvAt(rec, end, depth + 1));
    }
    const prev = toks[use.at - 1];
    if (isP(prev, '.') || isP(prev, '?.')) {
      const r = toks[use.at - 2];
      if (r && r.text === 'base' && !isP(toks[use.at - 3], '.')) { const enc = innermostType(rec, use.pos); return enc ? lookupProp(enc, use.name, -1, true) : 'unresolved'; }
      return on(recvAt(rec, use.at - 2, depth + 1));
    }
    const next = toks[use.at + 1];
    if (typeOrDeclarator(toks, use.at)) return null;
    if ((isP(prev, '{') || isP(prev, ',')) && (isP(next, '=') || isP(next, ':'))) return 'unresolved';
    if (isP(next, ':') || isP(next, '::')) return 'unresolved';
    const def = innermostDef(rec, use.pos);
    if (def && localsOf(def).vars.has(use.name)) return null;
    if (def && def.params.some((p) => p.name === use.name)) return null;
    const enc = innermostType(rec, use.pos);
    // `Color.Red` where `Color` is both a property and an indexed type: either may be meant.
    if (isP(next, '.') && resolveTypeName(use.name, rec, use.pos, enc, def ? def.typeParams : undefined)) return 'unresolved';
    for (let o = enc; o; o = o.outer) {
      const hit = lookupProp(o, use.name, -1);
      // `Version.Parse(…)` where the property `Version` is of type `Version`: the type is meant.
      if (Array.isArray(hit) && isP(next, '.') && hit.some((d) => String(d.returns || '').replace(/\?$/, '').replace(/^.*\./, '') === use.name)) return 'unresolved';
      if (hit) return hit;
      if (o.fields.has(use.name) || hierarchy(o).types.some((x) => x.members.has(use.name) && !x.props.has(use.name))) return null;
    }
    return enc && enclosingOpen(enc) ? 'unresolved' : null;
  }

  // ---- the contract ----------------------------------------------------------------------

  const scopeNote = () => `C# callers from syntax only: ${scope}${skipped + notIndexed ? `, ${skipped + notIndexed} C# file(s) not indexed${skipped ? ` (${skipped} unreadable or over ${MAX_FILE_BYTES / 1024 / 1024} MiB)` : ''}` : ''}${partial ? '; the SDK\'s implicit usings are assumed (the web SDK\'s)' : ''}; calls through an interface or an override are listed (labelled) only as far as the indexed files show them; extension methods on types outside them, method groups, reflection and receivers whose type is not written are not resolved`;

  /** @param {string} file @param {number|undefined} pos @param {string|null} className @param {string} name @returns {DefRec|null} */
  function targetDef(file, pos, className, name) {
    const rec = byFile.get(file);
    if (!rec) return null;
    const at = pos != null ? rec.byPos.get(pos) : undefined;
    if (at) return at;
    return rec.defs.find((d) => d.name === name && (d.type ? d.type.simple : null) === (className || null)) || null;
  }

  /** @param {DefRec} def @returns {Array<{ rec: FileRec, use: Use }>} */
  const usesOf = (def) => (def.member === 'constructor' || def.member === 'primary-constructor'
    ? [...(usesByName.get(`new ${def.name}`) || []), ...(usesByName.get('new <this>') || []), ...(usesByName.get('new <base>') || []), ...(usesByName.get('new <new()>') || [])]
    : usesByName.get(def.name) || []);

  // Counts for the verification harness: methods hit by the undeclared-base rule (C-D5).
  const undeclaredBase = new Set();

  /**
   * Why `def`'s callers may be more than its direct calls: dispatch through an interface or a
   * base it implements or overrides, a base the index does not declare. `through`: what
   * `throughOf` found (the interface members and base methods whose calls are listed).
   * @param {DefRec} def @param {Through} through @returns {string[]}
   */
  function dispatchReasons(def, through) {
    /** @type {string[]} */
    const out = [];
    // Who else a listed call may run: implementations at instantiations that may be this one's;
    // those at other type arguments (S2) only through a call whose type arguments are not written.
    const alsoReach = (/** @type {number} */ impls, /** @type {number|undefined} */ otherArgs) => {
      const others = impls - 1;
      const at = otherArgs ? ` (and ${otherArgs} implementation(s) at other type arguments, when a call's type arguments are not written)` : '';
      return `may also reach ${others > 0 ? `${others} other implementation(s) in the indexed files` : 'implementations outside the indexed files'}${at}`;
    };
    const t = def.type;
    if (!t) return out;
    if (def.inInterface) { out.push(`a member of the interface \`${t.simple}\`: calls through it reach its implementations, and calls written on an implementation are not listed here`); return out; }
    if (def.explicit && def.mods.has('static')) { out.push(`an explicit implementation of a static member of \`${def.explicit.replace(/<\d+>/g, '')}\`: it is called through a type parameter, which is not followed`); return out; }
    if (def.mods.has('static')) return out;
    if (def.explicit) {
      // S4: called only through its interface; those calls are `throughOf`'s.
      const iface = def.explicit.replace(/<\d+>/g, '');
      if (!through.ifaces.length) out.push(`an explicit implementation of \`${iface}\`: ${through.unmatched.length ? 'which member of it is not known' : 'the interface is not in the indexed files'}, so calls through it are not listed`);
      for (const { member, impls, otherArgs } of through.ifaces) {
        out.push(`an explicit implementation of \`${iface}.${member.name}\`: calls through it are listed as "through \`${iface}\`" and ${alsoReach(impls, otherArgs)}`);
      }
      if (through.genericSkipped) out.push(`${through.genericSkipped} call(s) through a generic interface whose type arguments are not known or differ are not listed`);
      if (through.ambiguousSkipped) out.push(`${through.ambiguousSkipped} call(s) through an interface that match several overloads are not listed`);
      return out;
    }
    const h = hierarchy(t);
    // Interface members it implements: their calls are listed, labelled; other implementations
    // (or other assemblies, for a public interface) may be what those calls run.
    for (const { member, impls, otherArgs } of through.ifaces) {
      out.push(`implements \`${member.type ? member.type.simple : '?'}.${member.name}\`: calls through it are listed as "through \`${member.type ? member.type.simple : '?'}\`" and ${alsoReach(impls, otherArgs)}`);
    }
    if (through.ambiguousSkipped) out.push(`${through.ambiguousSkipped} call(s) through an interface or a base type that match several overloads are not listed`);
    if (through.genericSkipped) out.push(`${through.genericSkipped} call(s) through a generic interface whose type arguments are not known or differ are not listed`);
    /** @type {string[]} */
    const notListed = [];
    for (const m of through.unmatched) {
      const name = m.through === t ? `\`${m.iface.simple}\`` : `\`${m.iface.simple}\` (through \`${m.through.simple}\`)`;
      if (!notListed.includes(name)) notListed.push(name);
    }
    if (notListed.length) out.push(`may implement a member of ${notListed.join(', ')}${notListed.some((n) => n.includes('(through')) ? `, a type derived from \`${t.simple}\`` : ''}: calls through it are not listed`);
    // A base method of the same parameters it hides or overrides (not through `override`).
    if (!def.mods.has('override')) {
      const hides = h.types.slice(1).filter((x) => x.kind !== 'interface' && (x.methods.get(def.name) || []).some((m) => m.paramKey === def.paramKey)).map((x) => `\`${x.simple}\``);
      if (hides.length) out.push(`hides a member of ${hides.join(', ')}: calls written on ${hides.length > 1 ? 'them' : 'it'} are not listed`);
    }
    const pubInst = def.member === 'method' && def.mods.has('public') && !t.sealed;
    const derivedOutside = pubInst ? [...new Set(derivedOf(t).flatMap((x) => hierarchy(x).outside.filter((o) => !h.outside.includes(o)).map((o) => `\`${o}\` (of \`${x.simple}\`)`)))] : [];
    if (derivedOutside.length) out.push(`may implement a member of ${derivedOutside.slice(0, 3).join(', ')}${derivedOutside.length > 3 ? ', …' : ''}, not in the indexed files, through a type derived from \`${t.simple}\``);
    if (def.mods.has('override')) {
      out.push(through.bases.length
        ? `an override of \`${through.bases.map((b) => `${b.type ? b.type.simple : '?'}.${b.name}`).join('`, `')}\`: calls written on ${through.bases.length > 1 ? 'those types' : 'that type'} are listed as "through" it when their receiver may be this type; other receivers are not followed`
        : 'an override: calls written on its base type may run it and are not listed');
    } else if ((def.mods.has('virtual') || def.mods.has('abstract')) && !t.sealed) out.push('virtual: a call listed here may run an override');
    const pub = def.mods.has('public') || def.mods.has('protected');
    if (pub && h.outside.length && !through.ifaces.length && !through.unmatched.length && !through.bases.length) {
      undeclaredBase.add(def);
      out.push(`may be called through \`${h.outside[0]}\`, which is not in the indexed files`);
    }
    return out;
  }

  // ---- C8b: calls through an interface member or a base method (C-D5) --------------------

  /**
   * Each type of `x`'s hierarchy with its type parameters as `x` sees them (`class A : IFoo<User>`
   * gives `IFoo`'s `T` → `User`), starting from `sub0` for `x`'s own; nearest first, the class
   * chain in order. Bound: `MAX_HIERARCHY` types.
   * @param {TypeRec} x @param {Map<string, string>} sub0 @returns {Map<TypeRec, Map<string, string>>}
   */
  function viewsFrom(x, sub0) {
    /** @type {Map<TypeRec, Map<string, string>>} */
    const out = new Map();
    /** @type {Array<[TypeRec, Map<string, string>]>} */
    const queue = [[x, sub0]];
    while (queue.length && out.size < MAX_HIERARCHY) {
      const [y, sub] = /** @type {[TypeRec, Map<string, string>]} */ (queue.shift());
      if (out.has(y)) continue;
      out.set(y, sub);
      for (const b of y.bases) {
        const r = resolveTypeName(b.text, b.file, b.at, y.outer, y.typeParams);
        if (!r || typeof r === 'string' || out.has(r)) continue;
        const args = writtenArgs(b.written || '').map((a) => substType(normType(a), sub));
        queue.push([r, new Map([...r.typeParams].map((tp, n) => [tp, args[n] ?? '*']))]);
      }
    }
    return out;
  }
  // Cache: per type, its views with its own type parameters open (`*`); owner and lifetime: the index's.
  /** @param {TypeRec} x */
  const viewsOf = (x) => x.views || (x.views = viewsFrom(x, new Map([...x.typeParams].map((tp) => [tp, '*']))));

  // Cache: per type and interface, each instantiation of the interface in the type's hierarchy
  // (owner, lifetime: the index's).
  /** @type {Map<TypeRec, Map<TypeRec, Array<Map<string, string>>>>} */
  const instances = new Map();
  /**
   * Each instantiation of interface `iface` in `x`'s hierarchy, as its view of the type
   * parameters: `class M : IRepo<User>, IRepo<Order>` has two, where `viewsOf` keeps the
   * first. Like `viewsFrom`, but a type is visited once per distinct argument list. Bound:
   * `MAX_HIERARCHY` visits. @param {TypeRec} x @param {TypeRec} iface @returns {Array<Map<string, string>>}
   */
  function instancesOf(x, iface) {
    let byIface = instances.get(x);
    if (!byIface) { byIface = new Map(); instances.set(x, byIface); }
    const had = byIface.get(iface);
    if (had) return had;
    /** @type {Array<Map<string, string>>} */
    const out = [];
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {Array<[TypeRec, Map<string, string>]>} */
    const queue = [[x, new Map([...x.typeParams].map((tp) => [tp, '*']))]];
    let visits = 0;
    while (queue.length && visits < MAX_HIERARCHY) {
      const [y, sub] = /** @type {[TypeRec, Map<string, string>]} */ (queue.shift());
      const key = `${y.path.join('.')}<${[...sub.values()].join(',')}>@${y.namePos}`;
      if (seen.has(key)) continue;
      seen.add(key);
      visits++;
      if (y === iface) { out.push(sub); continue; }
      for (const b of y.bases) {
        const r = resolveTypeName(b.text, b.file, b.at, y.outer, y.typeParams);
        if (!r || typeof r === 'string') continue;
        const args = writtenArgs(b.written || '').map((a) => substType(normType(a), sub));
        queue.push([r, new Map([...r.typeParams].map((tp, n) => [tp, args[n] ?? '*']))]);
      }
    }
    // Stopped at the bound (S3): some instantiations may be missing; `throughOf` says so.
    if (queue.length) cutInstances.add(out);
    // None found (past the bound): the one view `viewsOf` has, as before.
    if (!out.length) { const v = viewsOf(x).get(iface); if (v) out.push(v); }
    byIface.set(iface, out);
    return out;
  }
  // `instancesOf` answers whose walk stopped at `MAX_HIERARCHY` (owner, lifetime: the index's).
  /** @type {WeakSet<Array<Map<string, string>>>} */
  const cutInstances = new WeakSet();

  /**
   * The type arguments written on an explicit implementation's interface (`IRepo<User>.Get`
   * → `['User']`), read from the text before its name; none when not written.
   * @param {DefRec} e @returns {string[]}
   */
  function explicitArgs(e) {
    const s = e.file.text;
    let i = e.namePos - 1;
    while (i >= 0 && /\s/.test(s[i])) i--;
    if (s[i] !== '.') return [];
    i--;
    while (i >= 0 && /\s/.test(s[i])) i--;
    if (s[i] !== '>') return [];
    const end = i + 1;
    let depth = 0;
    for (; i >= 0; i--) { if (s[i] === '>') depth++; else if (s[i] === '<' && --depth === 0) break; }
    return i < 0 ? [] : writtenArgs(`I${s.slice(i, end)}`);
  }

  /**
   * Whether `d`'s parameters are `m`'s as seen from type `x` (both in `x`'s hierarchy): the same
   * count of parameters and of method type parameters, each parameter's type the same after
   * substitution (`sameType`). `mView`: the instantiation of `m`'s interface to compare with
   * (`instancesOf`; default: `viewsOf`'s). @param {DefRec} d @param {DefRec} m @param {TypeRec} x
   * @param {Map<string, string>} [mView]
   */
  function sameParams(d, m, x, mView) {
    if (m.params.length !== d.params.length || m.typeParams.size !== d.typeParams.size || !m.type || !d.type) return false;
    const views = viewsOf(x);
    const ms = mView || views.get(m.type);
    const ds = views.get(d.type);
    if (!ms || !ds) return false;
    const mm = new Map(ms);
    [...m.typeParams].forEach((tp, n) => mm.set(tp, `§${n}`));
    const dm = new Map(ds);
    [...d.typeParams].forEach((tp, n) => dm.set(tp, `§${n}`));
    return m.params.every((p, n) => sameType(substType(normType(p.type), mm), substType(normType(d.params[n].type), dm)));
  }

  // Cache: the method implementing an interface member for a type, per instantiation of the
  // interface (owner, lifetime: the index's).
  /** @type {Map<DefRec, Map<TypeRec, Map<string, DefRec|null>>>} */
  const implementers = new Map();
  /**
   * The method of `x`'s class chain that implements interface member `m` for `x`, at the
   * instantiation `view` of `m`'s interface (`instancesOf`; default: `viewsOf`'s): the nearest
   * class with an explicit implementation of it (that implementation, when one of them has
   * its parameters) or one public instance method of its parameters. Null when not decided.
   * `class M : IRepo<User>, IRepo<Order>` implements `IRepo<T>.Save(T)` with `Save(User)` at
   * one and `Save(Order)` at the other.
   * @param {DefRec} m @param {TypeRec} x @param {Map<string, string>} [view] @returns {DefRec|null}
   */
  function implementerFor(m, x, view) {
    let byType = implementers.get(m);
    if (!byType) { byType = new Map(); implementers.set(m, byType); }
    let byView = byType.get(x);
    if (!byView) { byView = new Map(); byType.set(x, byView); }
    const v = view || (m.type ? viewsOf(x).get(m.type) : undefined) || new Map();
    const vk = [...v.values()].join(',');
    if (byView.has(vk)) return /** @type {DefRec|null} */ (byView.get(vk));
    /** @type {DefRec|null} */
    let found = null;
    const views = viewsOf(x);
    for (const y of views.keys()) {
      if (y.kind === 'interface') continue;
      const ys = views.get(y) || new Map();
      // An explicit implementation of the interface, at this instantiation where its type
      // arguments are written (`void IRepo<User>.Save(User u)`).
      const explicit = y.explicits.filter((e) => e.name === m.name && e.params.length === m.params.length
        && String(e.explicit).replace(/<\d+>/g, '').replace(/^.*\./, '') === (m.type && m.type.simple)
        && explicitArgs(e).every((a, n) => sameType(substType(normType(a), ys), v.get([...(/** @type {TypeRec} */ (m.type)).typeParams][n]) || '*')));
      if (explicit.length) {
        // Of its parameters: that one. Else (another overload's, or types spelled apart) not
        // decided: null, as before S4, so no other method takes its calls.
        const same = explicit.filter((e) => sameParams(e, m, x, v));
        found = same.length === 1 ? same[0] : null;
        break;
      }
      const hit = (y.methods.get(m.name) || []).filter((d) => !d.mods.has('static') && d.mods.has('public') && sameParams(d, m, x, v));
      if (hit.length === 1) found = hit[0];
      if (hit.length) break;
    }
    byView.set(vk, found);
    return found;
  }

  /**
   * @typedef {{ ifaces: Array<{ member: DefRec, impls: number, otherArgs?: number }>, unmatched: Array<{ iface: TypeRec, member: DefRec, through: TypeRec }>,
   *   bases: DefRec[], genericSkipped: number, ambiguousSkipped: number,
   *   sites: Array<{ rec: FileRec, use: Use, via: 'interface'|'override', name: string, member: DefRec }> }} Through
   */

  /**
   * The calls that may run `def` through dispatch (C-D5): calls resolved to an interface
   * member it implements (transitively: derived interfaces, through a base class; a generic
   * interface's call only where the receiver's written type arguments may be the
   * implementation's), and calls resolved to a base method it overrides whose receiver's type
   * may be `def`'s (not `base.M(…)`). Each is a may-call, labelled "through" the type. An
   * explicit implementation's interface member is the one its declaration names (S4). A
   * generic interface implemented at several type arguments is matched per instantiation:
   * each overload gets the calls whose receiver's arguments may be its own.
   * @param {DefRec} def @returns {Through}
   */
  function throughOf(def) {
    /** @type {Through} */
    const out = { ifaces: [], unmatched: [], bases: [], genericSkipped: 0, ambiguousSkipped: 0, sites: [] };
    const t = def.type;
    if (!t || def.member !== 'method' || def.inInterface || def.mods.has('static')) return out;
    /** @type {Set<DefRec>} */
    const listed = new Set();
    for (const m of def.explicit ? explicitMembersFor(def) : interfaceMembersFor(def)) {
      if (listed.has(m.member)) continue;
      const iface = /** @type {TypeRec} */ (m.member.type);
      const views = instancesOf(m.through, iface);
      // None found, or the walk stopped at its bound (S3 of the PR 2 review): not decided, a reason.
      if (!views.length) { out.unmatched.push(m); continue; }
      const impls0 = views.map((v) => implementerFor(m.member, m.through, v));
      // The instantiations this method implements; at the others another method (an overload
      // of other parameter types) or none found.
      const mine = views.filter((v, n) => impls0[n] === def);
      // Not decided where none was found: when this method implements none of them, or its
      // parameters could be that instantiation's (an overload of other types is not, S2).
      const undecided = views.some((v, n) => !impls0[n] && (!mine.length || sameParams(def, m.member, m.through, v)));
      if (undecided || cutInstances.has(views)) out.unmatched.push(m);
      if (!mine.length) continue;
      listed.add(m.member);
      // Other implementations a listed call may reach: those at an instantiation that may be
      // this method's (S2: an overload at other type arguments is counted apart, `otherArgs`;
      // only a call whose type arguments are not written reaches it).
      const mayBeMine = (/** @type {Map<string, string>} */ v) => mine.some((w) => [...iface.typeParams].every((tp) => sameType(v.get(tp) || '*', w.get(tp) || '*')));
      /** @type {Set<DefRec>} */
      const impls = new Set([def]);
      /** @type {Set<DefRec>} */
      const atOthers = new Set();
      for (const x of derivedOf(iface)) {
        if (x.kind === 'interface') continue;
        for (const v of instancesOf(x, iface)) {
          const d = implementerFor(m.member, x, v);
          if (d) (mayBeMine(v) ? impls : atOthers).add(d);
        }
      }
      for (const d of impls) atOthers.delete(d);
      out.ifaces.push({ member: m.member, impls: impls.size, otherArgs: atOthers.size });
      for (const { rec, use } of usesByName.get(m.member.name) || []) {
        if (use.kind !== 'call') continue;
        const hit = resolveUse(rec, use);
        if (!Array.isArray(hit) || !hit.includes(m.member)) continue;
        // Bound to several overloads: which one the call runs is not known.
        if (hit.length > 1) { out.ambiguousSkipped++; continue; }
        if (iface.typeParams.size) {
          const recv = receiverOf(rec, use);
          const view = recv && recv.t === 'type' ? (recv.args ? viewsFrom(recv.type, new Map([...recv.type.typeParams].map((tp, n) => [tp, /** @type {string[]} */ (recv.args)[n]]))) : viewsOf(recv.type)).get(iface) : null;
          // A receiver without written arguments (`this`, a bare call inside the interface) keeps them open.
          const ok = view && recv && recv.t === 'type' && (recv.args || recv.type === iface || !recv.type.typeParams.size)
            && mine.some((implView) => [...iface.typeParams].every((tp) => sameType(view.get(tp) || '*', implView.get(tp) || '*')));
          if (!ok) { out.genericSkipped++; continue; }
        }
        out.sites.push({ rec, use, via: 'interface', name: iface.simple, member: m.member });
      }
    }
    if (def.mods.has('override')) {
      for (const y of viewsOf(t).keys()) {
        if (y === t || y.kind === 'interface') continue;
        const b = (y.methods.get(def.name) || []).find((m) => !m.mods.has('static') && (m.mods.has('virtual') || m.mods.has('abstract') || m.mods.has('override')) && sameParams(def, m, t));
        if (!b) continue;
        out.bases.push(b);
        if (!b.mods.has('override')) break;
      }
      const chain = viewsOf(t);
      for (const b of out.bases) {
        for (const { rec, use } of usesByName.get(b.name) || []) {
          if (use.kind !== 'call') continue;
          const hit = resolveUse(rec, use);
          if (!Array.isArray(hit) || !hit.includes(b)) continue;
          if (hit.length > 1) { out.ambiguousSkipped++; continue; }
          const r = rec.toks[use.at - 2];
          if (r && r.text === 'base' && isP(rec.toks[use.at - 1], '.')) continue; // non-virtual
          const recv = receiverOf(rec, use);
          if (!recv || recv.t !== 'type' || recv.static || !chain.has(recv.type)) continue;
          out.sites.push({ rec, use, via: 'override', name: /** @type {TypeRec} */ (b.type).simple, member: b });
        }
      }
    }
    return out;
  }

  /**
   * The receiver of a call: `x` of `x.M(…)`, else the enclosing type (`M(…)`: `this`).
   * @param {FileRec} rec @param {Use} use @returns {Recv|null}
   */
  function receiverOf(rec, use) {
    const dot = isP(rec.toks[use.at - 1], '.') || isP(rec.toks[use.at - 1], '?.') ? use.at - 1 : -1;
    if (dot >= 0) return recvAt(rec, dot - 1, 0);
    const enc = innermostType(rec, use.pos);
    return enc ? { t: 'type', type: enc, static: false } : null;
  }

  // Cache: indexed types derived from each type, transitively (owner, lifetime: the index's).
  /** @type {Map<TypeRec, TypeRec[]>|null} */
  let derivedIndex = null;

  /** @param {TypeRec} t @returns {TypeRec[]} The indexed types whose hierarchy holds `t` (not `t` itself). */
  function derivedOf(t) {
    if (!derivedIndex) {
      derivedIndex = new Map();
      const all = new Set([...typesByKey.values()].flat());
      for (const rec of byFile.values()) for (const ft of rec.fileTypes.values()) all.add(ft);
      for (const x of all) {
        for (const b of hierarchy(x).types.slice(1)) {
          let list = derivedIndex.get(b);
          if (!list) { list = []; derivedIndex.set(b, list); }
          list.push(x);
        }
      }
    }
    return derivedIndex.get(t) || [];
  }

  /**
   * The indexed interface members a public instance method may implement (B4; C8b lists the
   * calls through them): a member of the same name and parameter count in an interface of the
   * method's type's hierarchy, or — for a class that is not sealed — of an indexed type derived
   * from it (a derived class may implement an interface with an inherited method). Parameter
   * types are not compared: generic parameters (`IHandler<T>.Handle(T)`), aliases and
   * spellings (`System.String`, `int?`) would need a binder, so the match errs towards more.
   * `through`: the type whose hierarchy holds the interface (the method's own type or a derived
   * one).
   * @param {DefRec} def @returns {Array<{ iface: TypeRec, member: DefRec, through: TypeRec }>}
   */
  function interfaceMembersFor(def) {
    const t = def.type;
    /** @type {Array<{ iface: TypeRec, member: DefRec, through: TypeRec }>} */
    const out = [];
    if (!t || def.inInterface || def.explicit || def.mods.has('static') || def.member !== 'method') return out;
    // An implicit implementation is public; a type's own interfaces are checked for any access
    // so a private method of the name is incomplete too (it cannot implement, but errs safe).
    const throughs = [t, ...(def.mods.has('public') && !t.sealed ? derivedOf(t) : [])];
    const seen = new Set();
    for (const x of throughs) {
      for (const i of hierarchy(x).types) {
        if (i.kind !== 'interface' || i === t) continue;
        for (const m of i.methods.get(def.name) || []) {
          if (m.params.length !== def.params.length || seen.has(m)) continue;
          seen.add(m);
          out.push({ iface: i, member: m, through: x });
        }
      }
    }
    return out;
  }

  /**
   * The indexed interface members an explicit implementation (`void IFoo.M()`) may implement
   * (S4): a member of its name and parameter count in the interface its declaration names
   * (by simple name and arity), in its type's hierarchy. Which instantiation is the
   * implementer's: `implementerFor`. @param {DefRec} def
   * @returns {Array<{ iface: TypeRec, member: DefRec, through: TypeRec }>}
   */
  function explicitMembersFor(def) {
    const t = def.type;
    /** @type {Array<{ iface: TypeRec, member: DefRec, through: TypeRec }>} */
    const out = [];
    if (!t || !def.explicit || def.inInterface) return out;
    const named = String(def.explicit).replace(/^.*\./, '');
    const simple = named.replace(/<\d+>$/, '');
    const arity = Number((/<(\d+)>$/.exec(named) || [])[1] || 0);
    for (const i of hierarchy(t).types) {
      if (i.kind !== 'interface' || i.simple !== simple || i.typeParams.size !== arity) continue;
      for (const m of i.methods.get(def.name) || []) if (m.params.length === def.params.length) out.push({ iface: i, member: m, through: t });
    }
    return out;
  }

  /**
   * @param {{ file: string, className?: string|null, name: string, pos?: number }} target
   * @returns {{ callers: import('../types').SyntacticCaller[], incompleteReason: string|null, incompleteCodes: string[] }}
   *   `incompleteCodes`: one code per reason (src/engine/reason-codes.js, CALLER_CODES).
   */
  function callersOfWithStatus(target) {
    const def = targetDef(target.file, target.pos, target.className || null, target.name);
    /** @type {string[]} */
    const reasons = [];
    /** @type {string[]} */
    const codes = [];
    /** @param {string} code @param {string} text */
    const add = (code, text) => { reasons.push(text); codes.push(code); };
    if (partial) { add('syntax-only', scopeNote()); add('pr-files-only', 'the files outside the pull request were not read'); }
    if (!def) return { callers: [], incompleteReason: [scopeNote(), 'the member was not found in the indexed files'].join('; '), incompleteCodes: ['syntax-only', 'symbol-not-found'] };
    if (def.member === 'operator' || def.member === 'conversion' || def.member === 'top-level' || ((def.member === 'property' || def.member === 'indexer') && (def.explicit || !def.type))) {
      add('not-computed', `not computed: callers of a C# ${def.member === 'top-level' ? 'file\'s top-level statements' : def.member} are not searched yet`);
      return { callers: [], incompleteReason: reasons.join('; '), incompleteCodes: codes };
    }
    if (def.member === 'property' || def.member === 'indexer') return propertyCallers(def, reasons, codes);
    let valueUses = 0;
    let ambiguous = 0;
    const through = throughOf(def);
    /** @type {Array<{ rec: FileRec, use: Use, label: { via: 'interface'|'override', name: string }|null }>} */
    const sites = [];
    for (const { rec, use } of usesOf(def)) {
      const hit = resolveUse(rec, use);
      if (!hit || typeof hit === 'string' || !hit.includes(def)) continue;
      if (use.kind === 'ref') { valueUses++; continue; }
      if (hit.length > 1) ambiguous++;
      sites.push({ rec, use, label: null });
    }
    for (const x of through.sites) sites.push({ rec: x.rec, use: x.use, label: { via: x.via, name: x.name } });
    const callers = rowsOf(sites);
    for (const r of dispatchReasons(def, through)) add('dispatch-not-followed', r);
    if (def.extension && def.type && def.type.typeParams.size) add('unresolved-receivers', 'an extension method of a generic type: calls written as `x.' + def.name + '(…)` are not resolved');
    if (def.mods.has('partial') || (def.type && def.type.generated) || def.attributes.some((a) => GENERATED_ATTRIBUTES.has(a.replace(/Attribute$/, '')))) add('generated-not-read', 'generated or partial members are not read');
    const isCtor = def.member === 'constructor' || def.member === 'primary-constructor';
    if (isCtor && def.type) {
      if (def.min === 0 && !def.type.sealed && def.type.kind !== 'struct') add('implicit-calls-not-listed', 'a constructor without arguments: a derived constructor\'s implicit base call is not listed');
      if (def.member === 'primary-constructor' && def.type.kind === 'record') add('implicit-calls-not-listed', 'a record\'s primary constructor: deconstruction, `with` and patterns are not followed');
      if (/Attribute$/.test(def.type.simple)) add('generated-not-read', 'attribute usages are not read');
      const target = (usesByName.get('new <new()>') || []).filter(({ rec, use }) => arityMatches(def, use.argc) && resolveUse(rec, use) === 'unresolved').length;
      if (target) add('implicit-calls-not-listed', `${target} target-typed \`new(…)\` call(s) whose type is not written`);
    }
    if (def.file.ui && !def.mods.has('private')) add('generated-not-read', 'Razor/XAML calls are not read');
    const inIf = hiddenInIf.get(def.name) || 0;
    if (inIf) add('files-not-indexed', `${inIf} use(s) of the name \`${def.name}\` in code under an inactive \`#if\` branch (read with no symbols defined): calls there are not resolved`);
    const inSkipped = hiddenInSkipped.get(def.name) || 0;
    if (inSkipped) add('files-not-indexed', `${inSkipped} use(s) of the name \`${def.name}\` in C# file(s) that were not indexed (over ${MAX_FILE_BYTES / 1024 / 1024} MiB, or not readable as C#)`);
    if (!partial && unreadSkipped + notIndexed) add('files-not-indexed', `${unreadSkipped + notIndexed} C# file(s) could not be read: calls there are not seen`);
    if (valueUses) add('referenced-as-value', `used as a method group ${valueUses} time(s): calls through that delegate cannot be followed`);
    if (ambiguous) add('ambiguous-match', `${ambiguous} call(s) match several overloads with the same number of arguments: each such call is listed for every one of them`);
    return { callers, incompleteReason: reasons.length ? reasons.join('; ') : null, incompleteCodes: codes };
  }

  /**
   * The direct callers of the method declared at `pos` in `file` (C7 F3): its call sites the
   * index resolves to it alone, as rows. Left out: calls through an interface or a base
   * (labelled rows), calls that match several overloads of the same arity, method-group
   * uses, calls inside an `#if`/`#elif`/`#else` region (review S4: the server's configuration
   * may compile that branch out, so its omission is not a miss), and any member that is not
   * a method. Empty when no method is declared exactly at
   * `pos` (no fallback by name: a cross-check must not read another overload's calls).
   * @param {{ file: string, pos: number }} target
   * @returns {import('../types').SyntacticCaller[]}
   */
  function directCallersOf(target) {
    const rec = byFile.get(target.file);
    const def = rec ? rec.byPos.get(target.pos) : undefined;
    if (!def || def.member !== 'method') return [];
    /** @type {Array<{ rec: FileRec, use: Use, label: null }>} */
    const sites = [];
    for (const { rec: r, use } of usesOf(def)) {
      if (use.kind === 'ref') continue;
      if (r.conditional.some(([a, b]) => use.pos >= a && use.pos < b)) continue;
      const hit = resolveUse(r, use);
      if (!Array.isArray(hit) || hit.length !== 1 || hit[0] !== def) continue;
      sites.push({ rec: r, use, label: null });
    }
    return rowsOf(sites);
  }

  /**
   * Caller rows of call sites: one row per member (or type, or file) that holds a site, at its
   * name, with the CLI's label; a site once. A row is labelled ("through IFoo") only when all
   * its sites are (C-D5); a null label is a direct call.
   * @param {Array<{ rec: FileRec, use: Use, label: { via: 'interface'|'override', name: string }|null }>} sites
   * @returns {import('../types').SyntacticCaller[]}
   */
  function rowsOf(sites) {
    /** @type {Map<string, import('../types').SyntacticCaller>} */
    const out = new Map();
    /** @type {Map<import('../types').SyntacticCaller, Array<{ via: 'interface'|'override', name: string }|null>>} */
    const labels = new Map();
    /** @type {Set<string>} */
    const seenSites = new Set();
    for (const { rec, use, label } of sites) {
      const siteKey = `${rec.file}#${use.pos}`;
      if (seenSites.has(siteKey)) continue;
      seenSites.add(siteKey);
      const owner = innermostDef(rec, use.pos);
      const t = owner ? null : innermostType(rec, use.pos);
      const pos = owner ? owner.namePos : t ? t.namePos : 0;
      const id = `${rec.file}#${pos}`;
      let row = out.get(id);
      if (!row) {
        row = { file: rec.file, label: owner ? owner.label : t ? t.path.join('.').replace(/`(\d+)/g, '<$1>') : path.posix.basename(rec.rel), pos, callSites: [] };
        out.set(id, row);
        labels.set(row, []);
      }
      row.callSites.push({ start: use.pos, end: use.end });
      /** @type {any[]} */ (labels.get(row)).push(label);
    }
    for (const [row, ls] of labels) {
      if (!ls.length || ls.some((l) => !l)) continue;
      const all = /** @type {Array<{ via: 'interface'|'override', name: string }>} */ (ls);
      row.via = all.every((l) => l.via === 'override') ? 'override' : 'interface';
      row.text = `through ${[...new Set(all.map((l) => l.name))].join(', ')}`;
    }
    return [...out.values()];
  }

  /**
   * The reads and writes of a property or indexer on receivers the index typed (C-D4): always
   * incomplete. @param {DefRec} def @param {string[]} reasons @param {string[]} codes one per reason
   * @returns {{ callers: import('../types').SyntacticCaller[], incompleteReason: string, incompleteCodes: string[] }}
   */
  function propertyCallers(def, reasons, codes) {
    /** @type {Map<string, import('../types').SyntacticCaller>} */
    const out = new Map();
    let unresolved = 0;
    for (const { rec, use } of usesByName.get(`prop ${def.name}`) || []) {
      const hit = resolveUse(rec, use);
      if (hit === 'unresolved') { unresolved++; continue; }
      if (!Array.isArray(hit) || !hit.includes(def)) continue;
      const owner = innermostDef(rec, use.pos);
      const t = owner ? null : innermostType(rec, use.pos);
      const pos = owner ? owner.namePos : t ? t.namePos : 0;
      const id = `${rec.file}#${pos}`;
      let row = out.get(id);
      if (!row) {
        row = { file: rec.file, label: owner ? owner.label : t ? t.path.join('.').replace(/`(\d+)/g, '<$1>') : path.posix.basename(rec.rel), pos, callSites: [] };
        out.set(id, row);
      }
      row.callSites.push({ start: use.pos, end: use.end });
    }
    const what = def.member === 'indexer' ? 'an indexer: element accesses' : 'a property: reads and writes';
    reasons.push(`${what} are listed only on receivers the index typed; through an interface, a base or an override, object initializers, patterns and reflection they are not followed`);
    codes.push('dispatch-not-followed');
    if (unresolved) { reasons.push(`${unresolved} use(s) of the name on a receiver that could not be resolved`); codes.push('unresolved-receivers'); }
    return { callers: [...out.values()], incompleteReason: reasons.join('; '), incompleteCodes: codes };
  }

  // Cache: count of unresolved calls by name, built on first use (owner, lifetime: the index's).
  /** @type {Map<string, number>} */
  const unresolvedByName = new Map();
  /** @param {{ name: string }} target @returns {number} */
  function unresolvedCallsTo(target) {
    if (unresolvedByName.has(target.name)) return /** @type {number} */ (unresolvedByName.get(target.name));
    // Uses in code that was not read (inactive `#if` branches, files not indexed) count too.
    let n = (hiddenInIf.get(target.name) || 0) + (hiddenInSkipped.get(target.name) || 0);
    for (const k of [target.name, `new ${target.name}`]) for (const { rec, use } of usesByName.get(k) || []) if (use.kind !== 'ref' && resolveUse(rec, use) === 'unresolved') n++;
    unresolvedByName.set(target.name, n);
    return n;
  }

  /** @param {string} file @param {number} pos @returns {{ className: string|null, name: string }|null} */
  function symbolAt(file, pos) {
    const d = byFile.get(file)?.byPos.get(pos);
    return d ? { className: d.type ? d.type.simple : null, name: d.name } : null;
  }

  /**
   * The declarations the use at `pos` in `file` reaches (for the verification harness).
   * @param {string} file @param {number} pos @returns {Hit|undefined}
   */
  function targetsAt(file, pos) {
    const rec = byFile.get(file);
    const use = rec && (rec.uses || []).find((u) => u.pos === pos);
    return rec && use ? resolveUse(rec, use) : undefined;
  }

  /**
   * The editor's view of a method's dispatch (C5, C-D5): the interface members it implements
   * whose calls a language server lists apart (Roslyn: `Impl.M` and `IFoo.M` have disjoint
   * incoming calls, C0b), as positions to ask with the label their rows carry, and why its
   * callers may be more than the server and those positions list. A generic interface's member
   * is not a position (its calls on other type arguments would be listed): the index's calls
   * through it are `rows` (S3; the CLI's rows, labelled), with reasons. An explicit
   * implementation's interface member is a position, or rows when generic (S4).
   * Overrides are a reason only (the server's base-method callers are not asked). Null when
   * the index has no such member.
   * @param {{ file: string, className?: string|null, name: string, pos?: number }} target
   * @returns {{ targets: Array<{ file: string, pos: number, via: 'interface', text: string }>, reasons: string[],
   *   rows: import('../types').SyntacticCaller[] }|null}
   */
  function dispatchOf(target) {
    const rec = byFile.get(target.file);
    if (!rec) return null;
    let def = target.pos != null ? rec.byPos.get(target.pos) : undefined;
    if (!def) {
      // Not at that position (the text moved since the index was built): by name only when
      // one member has it; among overloads the index cannot tell which one is meant.
      const named = rec.defs.filter((d) => d.name === target.name && (d.type ? d.type.simple : null) === (target.className || null));
      if (named.length > 1) return { targets: [], reasons: [`${named.length} members named \`${target.name}\` and none where the C# syntax index has this one: the interface members it may implement are not known, and calls through them are not listed`], rows: [] };
      def = named[0];
    }
    if (!def) return null;
    const through = throughOf(def);
    const listed = through.ifaces.filter((i) => !(i.member.type && i.member.type.typeParams.size));
    const generic = through.ifaces.filter((i) => i.member.type && i.member.type.typeParams.size);
    // An explicit implementation's reason names each member, generic or not (both are listed).
    const reasons = dispatchReasons(def, { ...through, ifaces: def.explicit ? through.ifaces : listed, bases: [], genericSkipped: 0, ambiguousSkipped: 0 });
    // S3 (owner, 2026-11-22): a generic interface's member is not asked; the index's calls
    // through it whose receiver's type arguments may be this implementation's are the rows.
    const genericMembers = new Set(generic.map((g) => g.member));
    const rows = rowsOf(through.sites.filter((s) => s.via === 'interface' && genericMembers.has(s.member)).map((s) => ({ rec: s.rec, use: s.use, label: { via: s.via, name: s.name } })));
    for (const { member } of generic) {
      const name = member.type ? member.type.simple : '?';
      reasons.push(def.explicit
        ? `calls through the generic interface \`${name}\` are listed from the C# syntax index only where the receiver's type arguments may be this implementation's`
        : `implements \`${name}.${member.name}\` of a generic interface: calls through it are listed as "through \`${name}\`" from the C# syntax index, only where the receiver's type arguments are written and may be this implementation's`);
    }
    if (generic.length) {
      if (through.genericSkipped) reasons.push(`${through.genericSkipped} call(s) through a generic interface whose type arguments are not known or differ are not listed`);
      const untyped = unresolvedCallsTo({ name: def.name });
      if (untyped) reasons.push(`${untyped} call(s) of the name \`${def.name}\` on a receiver whose type the C# syntax index could not tell are not listed`);
    }
    const targets = listed.map(({ member }) => ({
      file: member.file.file, pos: member.namePos, via: /** @type {'interface'} */ ('interface'), text: `through ${member.type ? member.type.simple : '?'}`,
    }));
    return { targets, reasons, rows };
  }

  /**
   * The cross-check's query (C7 F3, review S5/S8/FP3/FP4): `directCallersOf`'s rows in files
   * not in `seen` (the files the server's answer has a caller in; compared by `keyOf`), in a
   * project loaded with `file`'s (`loadedWith`: decided from the solution files, not from
   * which answers came first), test files left out unless `withTests`; at most `cap` rows (by
   * file, then position; `more`: how many past it, after those filters). `unloaded`: rows left
   * out as in a project not loaded with `file`'s. So the editor sends the worker a file list
   * and gets back a bounded list, not every direct caller.
   * @param {{ file: string, pos: number, seen?: string[], withTests?: boolean, cap?: number }} target
   * @returns {{ rows: Array<import('../types').SyntacticCaller & { project: string }>, more: number, unloaded: number }}
   */
  function missedCallersOf({ file, pos, seen = [], withTests = true, cap = 200 }) {
    const { isTestPath } = require('../../engine/diff');
    const seenKeys = new Set(seen.map(keyOf));
    const target = recOf(file);
    const loaded = loadedWith(projectOfFile(file));
    let unloaded = 0;
    const all = directCallersOf({ file: target ? target.file : file, pos })
      .filter((c) => !seenKeys.has(keyOf(c.file)))
      .map((c) => ({ c, rec: /** @type {FileRec} */ (byFile.get(c.file)) }))
      .filter(({ rec }) => rec && (withTests || !isTestPath(rec.rel)))
      .filter(({ rec }) => loaded(rec.project) || (unloaded++, false))
      .sort((x, y) => (x.c.file < y.c.file ? -1 : x.c.file > y.c.file ? 1 : x.c.pos - y.c.pos));
    return { rows: all.slice(0, cap).map(({ c, rec }) => ({ ...c, project: rec.project })), more: Math.max(0, all.length - cap), unloaded };
  }

  // Paths as the editor's answers write them may differ from the index's in case and
  // separators on Windows (`c:\\…` from the editor, `C:\\…` from git; review FP4): compared
  // by `keyOf`, which folds case where paths are Windows paths.
  const windows = process.platform === 'win32' || /^[A-Za-z]:[\\/]/.test(root);
  /** @param {string} f */
  const keyOf = (f) => { const k = f.replace(/\\/g, '/'); return windows ? k.toLowerCase() : k; };
  /** @type {Map<string, FileRec>|null} */
  let byKey = null;
  /** @param {string} f @returns {FileRec|undefined} */
  function recOf(f) {
    if (!byKey) { byKey = new Map(); for (const rec of byFile.values()) byKey.set(keyOf(rec.file), rec); }
    return byFile.get(f) || byKey.get(keyOf(f));
  }
  /** @param {string} f @returns {string} `f`'s project directory, read or derived. */
  function projectOfFile(f) {
    const rec = recOf(f);
    if (rec) return rec.project;
    const rel = root ? path.relative(root, f).split(path.sep).join('/') : f;
    return projectOf(rel.replace(/\\/g, '/'));
  }
  /**
   * Which projects the C# extension has loaded when it has loaded `own` (review FP1, FP3):
   * those a solution file that lists `own` also lists (`own` too). With no solution file in
   * the repository, the extension opens every project: all. With solution files that do not
   * list `own`, none: `own` is outside the opened solution, so the server answers its file
   * alone and no omission is evidence. Stable for the index, unlike what the answers show.
   * Residual: with several solution files, one the extension did not open may list both.
   * @param {string} own @returns {(project: string) => boolean}
   */
  function loadedWith(own) {
    if (!solutions.length) return () => true;
    /** @type {Set<string>} */
    const peers = new Set();
    for (const list of solutions) if (list.includes(own)) for (const p of list) peers.add(p);
    return (p) => peers.has(p);
  }
  /** @param {string} own @returns {Set<string>} The projects `own` references, directly or not. */
  function referencedBy(own) {
    /** @type {Set<string>} */
    const out = new Set();
    const stack = [...(projectRefs[own] || [])];
    while (stack.length) {
      const p = /** @type {string} */ (stack.pop());
      if (out.has(p) || p === own) continue;
      out.add(p);
      stack.push(...(projectRefs[p] || []));
    }
    return out;
  }
  /** @param {FileRec} rec @param {number} pos Whether `pos` is inside an `#if` region of `rec`. */
  const inConditional = (rec, pos) => rec.conditional.some(([a, b]) => pos >= a && pos < b);

  /**
   * Whether the server's empty answer for the method at `pos` should have held a caller
   * (review M1, FP2): the index lists a direct call, or, with `askedInterface`, a call through
   * an interface, that the cross-check would count too: a call site outside every `#if`
   * region, in a project loaded with the method's (`loadedWith`), and, without `withTests`,
   * not in a test file. A call through a base is never evidence (Roslyn's override query does
   * not list it). Residual: a call the index cannot tell between same-arity overloads counts
   * for each of them.
   * @param {{ file: string, pos: number, name: string, className: string|null, askedInterface: boolean, withTests: boolean }} target
   * @returns {boolean}
   */
  function seesCallsOf({ file, pos, name, className, askedInterface, withTests }) {
    const { isTestPath } = require('../../engine/diff');
    const target = recOf(file);
    const loaded = loadedWith(projectOfFile(file));
    const answer = callersOfWithStatus({ file: target ? target.file : file, pos, name, className });
    return answer.callers.some((c) => {
      const rec = recOf(c.file);
      if (!rec || !(!c.via || (c.via === 'interface' && askedInterface))) return false;
      if (!withTests && isTestPath(rec.rel)) return false;
      return loaded(rec.project) && c.callSites.some((site) => !inConditional(rec, site.start));
    });
  }

  /**
   * A type for the load check (review S6, FP1): one the server must have loaded if it loaded
   * `file`'s project, and that a workspace symbol search finds by name alone. It is declared
   * once in the index by simple name, not partial, generated, nested, generic, in a test file,
   * a Razor/XAML project or inside an `#if` region (a target framework may compile it out);
   * in a project other than `file`'s that is loaded with it (`loadedWith`) and, without
   * solution files, that `file`'s project references. Preferred: a project `file`'s
   * references, then the longest name (a short one matches many symbols fuzzily, N6), then
   * by path. Null when there is none: the check is skipped, never failed.
   * @param {{ file: string }} target
   * @returns {{ name: string, file: string, project: string }|null}
   */
  function typeForLoadCheck({ file }) {
    const { isTestPath } = require('../../engine/diff');
    const ownProject = projectOfFile(file);
    const loaded = loadedWith(ownProject);
    const refs = referencedBy(ownProject);
    /** @param {string} p */
    const eligible = (p) => p !== ownProject && loaded(p) && (solutions.length > 0 || refs.has(p));
    /** @type {Map<string, number>} */
    const count = new Map();
    /** @type {Array<{ name: string, file: string, project: string, pos: number }>} */
    const candidates = [];
    for (const rec of byFile.values()) {
      for (const t of rec.fileTypes.values()) count.set(t.simple, (count.get(t.simple) || 0) + 1);
    }
    for (const list of typesByKey.values()) {
      for (const t of list) {
        count.set(t.simple, (count.get(t.simple) || 0) + (t.parts.length ? 1 : 0));
        const rec = t.parts[0];
        if (!rec || t.parts.length !== 1 || t.partial || t.generated || t.outer || t.arity || rec.ui || !eligible(t.project) || isTestPath(rec.rel)) continue;
        if (inConditional(rec, t.namePos)) continue;
        candidates.push({ name: t.simple, file: rec.file, project: t.project, pos: t.namePos });
      }
    }
    const rank = (/** @type {{ project: string }} */ c) => (refs.has(c.project) ? 0 : 1);
    candidates.sort((x, y) => rank(x) - rank(y) || y.name.length - x.name.length || (x.file < y.file ? -1 : x.file > y.file ? 1 : x.pos - y.pos));
    const pick = candidates.find((c) => count.get(c.name) === 1);
    return pick ? { name: pick.name, file: pick.file, project: pick.project } : null;
  }

  return { symbolAt, callersOfWithStatus, directCallersOf, missedCallersOf, seesCallsOf, typeForLoadCheck, unresolvedCallsTo, size: byFile.size, skipped, scopeNote, byFile, undeclaredBase, targetsAt, dispatchOf };
}

/**
 * The spans of `text` inside any `#if` … `#endif` (the active branch too, from the `#if`
 * line to its `#endif` line): code there is compiled or not by the configuration (`DEBUG`,
 * a target framework), which the index does not know (review S4). A `#` line in a
 * multi-line string counts as a directive here: a span too many, never one too few. Pure.
 * @param {string} text @returns {Array<[number, number]>} outermost spans, in order
 */
function conditionalSpans(text) {
  if (!/#\s*if/.test(text)) return [];
  /** @type {Array<[number, number]>} */
  const spans = [];
  let depth = 0;
  let start = 0;
  for (const m of text.matchAll(/^[ \t]*#[ \t]*(if|endif)\b[^\n]*/gm)) {
    if (m[1] === 'if') { if (depth++ === 0) start = /** @type {number} */ (m.index); } else if (depth > 0 && --depth === 0) spans.push([start, /** @type {number} */ (m.index) + m[0].length]);
  }
  if (depth > 0) spans.push([start, text.length]);
  return spans;
}

/**
 * The SDK implicit usings a project file enables: none unless `<ImplicitUsings>enable</…>`
 * (or `true`); the web SDK's list for `Microsoft.NET.Sdk.Web`.
 * @param {string} csproj @returns {string[]}
 */
function implicitUsingsOf(csproj) {
  if (!/<ImplicitUsings>\s*(enable|true)\s*<\/ImplicitUsings>/i.test(csproj)) return [];
  return /Sdk="Microsoft\.NET\.Sdk\.Web"/i.test(csproj) ? WEB_IMPLICIT_USINGS : IMPLICIT_USINGS;
}

module.exports = { createCsharpSyntacticIndex, conditionalSpans, implicitUsingsOf, IMPLICIT_USINGS, WEB_IMPLICIT_USINGS, MAX_FILE_BYTES, MAX_CHAIN_DEPTH, MAX_HIERARCHY };
