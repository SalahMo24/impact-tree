// @ts-check
'use strict';
// C# as a language provider (Part C, C3). Symbols come from the text outline
// (`csharpOutline`, ./outline.js, shaped as a language server's document symbols) in every
// environment (C-D3/C-D4: the editor's Roslyn server is asked only for callers, from C5), read
// through the shared `prepareFromServerSymbols` (../server-symbols.js). What is C#'s own here:
// which outline symbols are changed-symbol candidates and how they are keyed
// (`collectCsharpSymbols`, keys from ./keys.js), how an overload whose parameter list changed
// is paired with its old self (`pairCsharpOverloads`, J-D3), the header parser and kinds
// (./signature.js, C2) and which project a file belongs to (`csharpProjectOf`, ./rules.js).
//
// Callers: in the editor (C5), Roslyn's call hierarchy through the C# extension, with C#'s
// extras (./editor-extras.js: calls through interfaces as caller targets, labelled), once the
// probe (`editorCsharpProbe`) says the extension's projects are loaded; else, in the CLI and
// the no-checkout preview, a syntax-only index (./syntactic-index.js, C8a). Both paths read
// the changed members from the same outline, so their keys and kinds are the same.
//
// Engine modules are required where they are used: the registry (../index.js) loads this file,
// and src/engine/diff.js loads the registry.

const path = require('path');
const { csharpRules, csharpProjectOf } = require('./rules');
const { csharpKeyOf, overloadNameOf } = require('./keys');
const { lineStartsOf, lineOf } = require('../text');

/** @typedef {import('../types').CollectedSymbol} CollectedSymbol */
/** @typedef {import('./outline').CsharpSymbol} CsharpSymbol */

/**
 * A C# member as a changed-symbol candidate: a `CollectedSymbol` plus what `csharpKindsOf`
 * reads (`header`, `modifiers`, `inInterface`, `explicitInterface`) and the oracle's member
 * kind (`csharpKind`). `modifiers` is absent for a primary constructor and top-level
 * statements (no access to compare).
 * @typedef {CollectedSymbol & { header: string, className: string|null, nested: false,
 *   valueLike: false, decorators: string[], classNamePos: null, modifiers?: string[],
 *   inInterface: boolean, explicitInterface: string|null, csharpKind: string }} CsharpCollected
 */

/** @returns {typeof import('./signature')} */
const parser = () => require('./signature');

const TYPE_KINDS = new Set([5, 10, 11, 23]); // Class, Enum, Interface, Struct

/**
 * The changed-symbol candidates of one side of a C# file: every member the outline lists
 * (C-D4), keyed `Outer<1>.Inner.Name(T1, T2)` (C-D6, ./keys.js), a repeat of a key `#2`,
 * `#3` in source order across the file (partial declarations of one type share one key
 * space, as the syntax oracle). `label` is the key without the repeat number, a constructor
 * shown `new Type(T1)`; top-level statements are keyed and labelled with the file's basename.
 * `start`/`end` are Roslyn's `Span` (attributes in, doc comments out), `namePos` the name.
 * `sig`, `throws`, `modifiers` and `decorators` (attributes) come from the header parser.
 * `exported`: `public` or `protected`, a member of an interface or an explicit implementation.
 * Pure. Throws RangeError for a range outside `text`.
 * @param {CsharpSymbol[]} symbols `csharpOutline`'s answer for `text`.
 * @param {string} text
 * @param {{ throws?: boolean }} [options] `throws: false`: leave `throws` empty instead of
 *   lexing every member's body for its throw statements (the syntax index never reads them).
 * @returns {CsharpCollected[]}
 */
function collectCsharpSymbols(symbols, text, options = {}) {
  const withThrows = options.throws !== false;
  const starts = lineStartsOf(text);
  const p = parser();
  /** @type {Array<{ s: CsharpSymbol, path: string[] }>} */
  const members = [];
  /** @param {CsharpSymbol[]} list @param {string[]} typePath */
  const walk = (list, typePath) => {
    for (const s of list) {
      if (s.csharp) members.push({ s, path: typePath });
      else if (TYPE_KINDS.has(s.kind)) walk(/** @type {CsharpSymbol[]} */ (s.children || []), [...typePath, s.name]);
    }
  };
  walk(symbols, []);
  members.sort((a, b) => a.s.range.start - b.s.range.start);
  /** @type {Map<string, number>} */
  const seen = new Map();
  return members.map(({ s, path: typePath }) => {
    const info = /** @type {import('./outline').CsharpMemberInfo} */ (s.csharp);
    const { start, end } = s.range;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= text.length)) {
      throw new RangeError(`C# symbol ${s.name}: range ${start}..${end} is outside its text (length ${text.length})`);
    }
    const baseKey = info.member === 'top-level' ? s.name : csharpKeyOf(typePath, s.name);
    const n = (seen.get(baseKey) || 0) + 1;
    seen.set(baseKey, n);
    const decl = info.decl;
    const isConstructor = info.member === 'constructor' || info.member === 'primary-constructor';
    const declText = text.slice(start, end);
    const startLine = lineOf(starts, start);
    const endLine = lineOf(starts, end);
    const typeLabel = typePath.join('.');
    const modifiers = decl ? decl.modifiers : null;
    const exported = info.inInterface || !!(decl && decl.explicitInterface)
      || !!(modifiers && (modifiers.includes('public') || modifiers.includes('protected')));
    return {
      label: isConstructor ? `new ${typeLabel}${baseKey.slice(baseKey.lastIndexOf('<init>(') + 6)}` : baseKey,
      key: n === 1 ? baseKey : `${baseKey}#${n}`,
      simpleName: decl ? decl.name : info.typeName || s.name,
      className: info.typeName,
      nested: /** @type {false} */ (false),
      isConstructor,
      classNamePos: null,
      valueLike: /** @type {false} */ (false),
      namePos: s.selectionRange.start,
      startLine, endLine, span: endLine - startLine,
      start, end,
      decorators: decl ? decl.attributes : [],
      exported,
      ...(modifiers ? { modifiers } : {}),
      inInterface: info.inInterface,
      explicitInterface: decl ? decl.explicitInterface : null,
      csharpKind: info.member,
      sig: decl ? decl.sig : info.sig || null,
      header: decl ? decl.header : info.member === 'top-level' ? '' : p.normaliseHeader(declText),
      throws: decl && withThrows ? p.thrownOf(declText, decl.headerEnd) : new Set(),
    };
  });
}

/**
 * J-D3's overload pairing for C#: in a file where exactly one member of a name (in one type;
 * `overloadNameOf`: the key up to its parameter list and arity) disappears and exactly one of
 * that name appears, the head member takes the base member's key; its label stays the head's.
 * Pure: returns `head` with paired symbols copied.
 * @template {CollectedSymbol} S
 * @param {S[]} base
 * @param {S[]} head
 * @returns {S[]}
 */
function pairCsharpOverloads(base, head) {
  const baseKeys = new Set(base.map((s) => s.key));
  const headKeys = new Set(head.map((s) => s.key));
  /** @type {Map<string, { gone: S[], fresh: S[] }>} */
  const byName = new Map();
  const group = (/** @type {string} */ name) => {
    let g = byName.get(name);
    if (!g) { g = { gone: [], fresh: [] }; byName.set(name, g); }
    return g;
  };
  for (const b of base) if (!headKeys.has(b.key)) group(overloadNameOf(b.key)).gone.push(b);
  for (const h of head) if (!baseKeys.has(h.key)) group(overloadNameOf(h.key)).fresh.push(h);
  /** @type {Map<S, string>} */
  const renamed = new Map();
  for (const { gone, fresh } of byName.values()) {
    if (gone.length === 1 && fresh.length === 1) renamed.set(fresh[0], gone[0].key);
  }
  if (!renamed.size) return head;
  return head.map((h) => (renamed.has(h) ? { ...h, key: /** @type {string} */ (renamed.get(h)) } : h));
}

/** @param {CollectedSymbol} symbol @returns {string} The parsed signature shown, else the header text. */
const renderCsharpSymbolSig = (symbol) => (symbol.sig
  ? parser().renderCsharpSig(/** @type {any} */ (symbol.sig))
  : /** @type {CsharpCollected} */ (symbol).header);

/**
 * C#'s spec for the shared `prepareFromServerSymbols`.
 * @returns {import('../server-symbols').ServerSymbolSpec}
 */
function csharpSpec() {
  return {
    rules: csharpRules,
    serverName: 'the C# text scan',
    installHint: 'C# files are read from their text',
    collect: (symbols, text) => collectCsharpSymbols(/** @type {CsharpSymbol[]} */ (symbols), text),
    renderSig: renderCsharpSymbolSig,
    kindsOf: (base, head) => parser().csharpKindsOf(/** @type {any} */ (base), /** @type {any} */ (head)),
    pairSymbols: pairCsharpOverloads,
    componentOf: csharpProjectOf,
  };
}

/** What the syntax index does not resolve, for the preview's `callersScope` (types.js, PreparedLanguage). */
const UNRESOLVED = 'calls through an interface or an override beyond the indexed files (those it sees are listed, labelled "through"), extension methods on types outside them, method groups, reflection, generated members, and receivers whose type is not written';

/**
 * The changed, added and deleted C# members and their signature kinds from the text alone
 * (`csharpOutline`, then `collectCsharpSymbols`, the header parser, the overload pairing and
 * the shared matching), in units of `csharpProjectOf` (or `ctx.unit`, the preview's), with
 * callers from a syntax-only index (./syntactic-index.js, C8a) shared by every unit. The index
 * reads `ctx.syntacticSources` when given (the preview: the PR's C# files, implicit usings
 * assumed from the web SDK, no answer complete), else the repository per C-D8
 * (`indexRepository`). A file the outline cannot read (null) is reported by the shared
 * pipeline as not analysed, never as a file without members. `ctx.hooks` is not read.
 * @param {import('../types').PrepareContext} ctx
 * @returns {Promise<import('../types').PreparedLanguage>}
 */
async function prepareSyntactic(ctx) {
  const { createSyntacticResolver } = require('../../engine/resolver-syntactic');
  const { csharpOutline } = require('./outline');
  /** @type {import('../types').LanguageServices} */
  const services = /** @type {any} */ ({
    available: async () => ({ ok: true }),
    documentSymbols: async (/** @type {import('../types').DocRef} */ doc) => csharpOutline(/** @type {string} */ (doc.text), { fileName: path.basename(doc.file) }),
  });
  // A stand-in until the units are known: the index is built once, for all of them, below.
  const pending = Object.freeze({ pending: true });
  const answer = await require('../server-symbols').prepareFromServerSymbols(
    { ...ctx, hooks: { services, makeResolver: () => /** @type {any} */ (pending) } }, csharpSpec());
  if (!answer.units.length) return answer;
  /** @type {any[]} */
  const changed = answer.units.flatMap((u) => [...u.changed, ...u.deleted]);
  const { createCsharpSyntacticIndex, WEB_IMPLICIT_USINGS } = require('./syntactic-index');
  const idx = ctx.syntacticSources
    ? createCsharpSyntacticIndex(ctx.syntacticSources.filter((s) => csharpRules.handles(s.path)), {
      root: ctx.repo, scope: `the pull request's own files (${ctx.syntacticSources.length} C# file(s) indexed)`, partial: true, implicitUsings: WEB_IMPLICIT_USINGS,
    })
    : indexRepository(ctx, changed);
  const { isTestFile } = require('../../engine/diff');
  const resolver = {
    ...createSyntacticResolver(idx, /** @type {any} */ ({ isTestPath: (/** @type {string} */ file) => isTestFile(ctx.repo, file), indexCode: 'syntax-only' })),
    // The syntax-only answers are lower bounds, so a blast radius counted from them is one too.
    callersLowerBound: true,
  };
  for (const unit of answer.units) unit.resolver = /** @type {any} */ (resolver);
  const files = new Set(changed.map((c) => c.relPath)).size;
  if (files) ctx.warnings.push(`${files} changed C# file(s) read from their text: changed members and signature kinds; ${idx.scopeNote()}`);
  return { ...answer, extras: { ...answer.extras, scopeNote: idx.scopeNote(), unresolved: UNRESOLVED } };
}

// Directories whose C# files are build output (C-D8), at any depth.
const NOT_SOURCE_DIRS = new Set(['bin', 'obj', 'node_modules']);
const UI_FILE = /\.(razor|cshtml|xaml|axaml)$/i;

/**
 * The CLI's C# index (C-D8 (a)): every C# file of the repository the C# rules handle, from the
 * tracked and untracked files, read from disk, bounded by `REPO_MAX_FILES`/`REPO_MAX_BYTES`
 * (../repository-files.js): past the bound, the changed projects' files plus the files that
 * mention a changed name. Implicit usings from the `.csproj` files (`projectFacts`); projects
 * with Razor/XAML files are passed as `uiDirs`. When the files cannot be listed, the changed
 * files only, and the scope says so. Reads the file system and the repository.
 * @param {import('../types').PrepareContext} ctx
 * @param {any[]} changed The changed and deleted symbols.
 */
function indexRepository(ctx, changed) {
  const { createCsharpSyntacticIndex, MAX_FILE_BYTES } = require('./syntactic-index');
  const { pickRepositoryFiles, REPO_MAX_FILES, REPO_MAX_BYTES } = require('../repository-files');
  const read = readerOf(ctx.repo);
  const changedPaths = new Set(ctx.files.map((f) => f.path).filter((p) => csharpRules.handles(p)));
  const repoFiles = listRepositoryCsharp(ctx.repo, ctx.git);
  if (!repoFiles) {
    const sources = /** @type {Array<{ path: string, text: string }>} */ ([...changedPaths].map((rel) => ({ path: rel, text: read(rel) })).filter((s) => s.text != null));
    return createCsharpSyntacticIndex(sources, { root: ctx.repo, scope: `the changed files only (the repository's files could not be listed; ${sources.length} C# file(s) indexed)`, partial: true });
  }
  const { projects, listed, usingsByProject, uiDirs, solutions, projectRefs } = repoFiles;
  const names = new Set(changed.map((c) => c.simpleName));
  const changedDirs = [...changedPaths].map((rel) => csharpProjectDir(rel, projects));
  const picked = pickRepositoryFiles(listed, read, {
    changedPaths, names, keep: (rel) => changedPaths.has(rel) || changedDirs.some((d) => d === '' || rel.startsWith(`${d}/`)), maxFileBytes: MAX_FILE_BYTES,
  });
  const scope = picked.bounded
    ? `the repository's changed projects and the files that mention a changed name (${picked.sources.length} of ${listed.length} C# file(s) indexed: over the bound of ${REPO_MAX_FILES} files or ${REPO_MAX_BYTES / 1024 / 1024} MiB)`
    : `the repository (${picked.sources.length} C# file(s) indexed)`;
  return createCsharpSyntacticIndex(picked.sources, {
    root: ctx.repo, scope, notIndexed: picked.notIndexed, partial: picked.bounded, projects, projectUsings: usingsByProject, uiDirs, solutions, projectRefs,
  });
}

/** @param {string} repo @returns {(rel: string) => string|null} Reads a file of `repo`. */
function readerOf(repo) {
  const fs = require('fs');
  return (rel) => { try { return fs.readFileSync(path.join(repo, rel), 'utf8'); } catch { return null; } };
}

/**
 * The repository's C# source files with their sizes on disk (tracked and untracked, build
 * output left out), its projects and their facts; null when git cannot list the files.
 * Reads the file system and the repository.
 * @param {string} repo @param {ReturnType<typeof import('../../engine/git').makeGit>|null|undefined} git
 */
function listRepositoryCsharp(repo, git) {
  const fs = require('fs');
  const out = git && git.tryRaw(['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  if (out == null) return null;
  const all = [...new Set(String(out).split('\0').filter(Boolean))];
  const projects = all.filter((rel) => /\.csproj$/i.test(rel));
  const { usingsByProject, uiDirs, solutions, projectRefs } = projectFacts(projects, all, readerOf(repo));
  const listed = all
    .filter((rel) => csharpRules.handles(rel) && !path.posix.dirname(rel).split('/').some((d) => NOT_SOURCE_DIRS.has(d)))
    .flatMap((rel) => { try { return [{ path: rel, size: fs.statSync(path.join(repo, rel)).size }]; } catch { return []; } });
  return { projects, listed, usingsByProject, uiDirs, solutions, projectRefs };
}

/**
 * The editor's whole-repository C# index (C5 S1), or none: every C# source file while the
 * repository is within `maxFiles` files and `maxBytes` bytes (sizes on disk, checked before
 * any file is read); past either, no index (never a partial one: a truncated index can
 * resolve a call to the wrong member) and a reason naming the counts and the bound. The
 * CLI's `indexRepository` is unchanged. Reads the file system and the repository.
 * @param {string} repo @param {ReturnType<typeof import('../../engine/git').makeGit>} git
 * @param {{ maxFiles: number, maxBytes: number, label?: string }} bound `label` names the bound
 *   in the reason ("the editor's bound" by default).
 * @returns {{ index: any, files: number, bytes: number, reason: string|null }}
 */
function indexRepositoryWithin(repo, git, { maxFiles, maxBytes, label = 'the editor\'s bound' }) {
  const { createCsharpSyntacticIndex, MAX_FILE_BYTES } = require('./syntactic-index');
  const { pickRepositoryFiles } = require('../repository-files');
  const repoFiles = listRepositoryCsharp(repo, git);
  if (!repoFiles) return { index: null, files: 0, bytes: 0, reason: 'git could not list the repository\'s files' };
  const { projects, listed, usingsByProject, uiDirs, solutions, projectRefs } = repoFiles;
  const bytes = listed.reduce((n, f) => n + f.size, 0);
  const mib = (/** @type {number} */ n) => `${Math.round((n / 1024 / 1024) * 10) / 10} MiB`;
  if (listed.length > maxFiles || bytes > maxBytes) {
    return {
      index: null, files: listed.length, bytes,
      reason: `the repository has ${listed.length} C# file(s), ${mib(bytes)}, over ${label} of ${maxFiles} files or ${mib(maxBytes)}`,
    };
  }
  const picked = pickRepositoryFiles(listed, readerOf(repo), { changedPaths: new Set(), names: new Set(), maxFiles, maxBytes, maxFileBytes: MAX_FILE_BYTES });
  const index = createCsharpSyntacticIndex(picked.sources, {
    root: repo, scope: `the repository (${picked.sources.length} C# file(s) indexed)`, notIndexed: picked.notIndexed, projects, projectUsings: usingsByProject, uiDirs, solutions, projectRefs,
  });
  return { index, files: listed.length, bytes, reason: null };
}

/**
 * The directory of the nearest `.csproj` above `rel` among `projects` ('' at the root), else
 * `rel`'s own directory. Pure.
 * @param {string} rel @param {string[]} projects
 */
function csharpProjectDir(rel, projects) {
  /** @type {string|null} */
  let best = null;
  for (const p of projects) {
    const d = path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p);
    if ((d === '' || rel.startsWith(`${d}/`)) && (best === null || d.length > best.length)) best = d;
  }
  return best === null ? path.posix.dirname(rel) : best;
}

/**
 * The implicit usings by project directory (`csharpProjectDir`'s; `usings`: their union, for
 * reports) and the project directories with Razor/XAML files.
 * @param {string[]} projects @param {string[]} all @param {(rel: string) => string|null} read
 */
function projectFacts(projects, all, read) {
  const { implicitUsingsOf } = require('./syntactic-index');
  /** @type {Set<string>} */
  const usings = new Set();
  /** @type {Record<string, string[]>} */
  const usingsByProject = {};
  for (const p of projects) {
    const own = implicitUsingsOf(read(p) || '');
    if (!own.length) continue;
    const dir = path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p);
    // Two project files in one directory: the union (their files are the same).
    usingsByProject[dir] = [...new Set([...(usingsByProject[dir] || []), ...own])];
    for (const u of own) usings.add(u);
  }
  /** @type {Set<string>} */
  const uiDirs = new Set();
  for (const rel of all) if (UI_FILE.test(rel)) uiDirs.add(csharpProjectDir(rel, projects));
  // Review FP1/FP3: the projects each solution file lists, and each project's references.
  const known = new Set(projects);
  /** @type {string[][]} */
  const solutions = [];
  for (const rel of all) {
    if (!SOLUTION_FILE.test(rel)) continue;
    const listed = solutionProjects(rel, read(rel) || '').filter((p) => known.has(p));
    if (listed.length) solutions.push([...new Set(listed.map(projectDirOf))]);
  }
  /** @type {Record<string, string[]>} */
  const projectRefs = {};
  for (const p of projects) {
    const refs = projectReferences(p, read(p) || '').filter((r) => known.has(r)).map(projectDirOf);
    if (refs.length) projectRefs[projectDirOf(p)] = [...new Set([...(projectRefs[projectDirOf(p)] || []), ...refs])];
  }
  return { usings: [...usings], usingsByProject, uiDirs: [...uiDirs], solutions, projectRefs };
}

const SOLUTION_FILE = /\.(sln|slnx|slnf)$/i;

/** @param {string} csproj A project file's repository path. @returns {string} Its directory ('' at the root). */
function projectDirOf(csproj) {
  const d = path.posix.dirname(csproj);
  return d === '.' ? '' : d;
}

/**
 * A path written in a solution or project file (`\` or `/`, relative to `dir`) as a
 * repository path; null when it leaves the repository or uses an MSBuild property. Pure.
 * @param {string} dir @param {string} written
 */
function repoPathOf(dir, written) {
  if (/\$\(/.test(written)) return null;
  const rel = path.posix.normalize(path.posix.join(dir, written.trim().replace(/\\/g, '/')));
  return rel.startsWith('../') || rel === '..' || path.posix.isAbsolute(rel) ? null : rel;
}

/**
 * The `.csproj` paths a solution file lists, as repository paths: a `.sln`'s `Project(...)`
 * lines, a `.slnx`'s `<Project Path=…>`, a `.slnf`'s `solution.projects` (relative to its
 * `solution.path`). Pure.
 * @param {string} rel The solution file's repository path. @param {string} text
 * @returns {string[]}
 */
function solutionProjects(rel, text) {
  const dir = projectDirOf(rel);
  /** @type {string[]} */
  let written = [];
  /** @type {string} */
  let base = dir;
  if (/\.slnf$/i.test(rel)) {
    try {
      const json = JSON.parse(text.replace(/^\uFEFF/, ''));
      const sln = json && json.solution;
      written = Array.isArray(sln && sln.projects) ? sln.projects.filter((/** @type {unknown} */ x) => typeof x === 'string') : [];
      if (sln && typeof sln.path === 'string') base = path.posix.dirname(repoPathOf(dir, sln.path) || rel);
      if (base === '.') base = '';
    } catch { return []; }
  } else if (/\.slnx$/i.test(rel)) {
    for (const m of text.matchAll(/<Project\b[^>]*\bPath\s*=\s*"([^"]+\.csproj)"/gi)) written.push(m[1]);
  } else {
    for (const m of text.matchAll(/^Project\("[^"]*"\)\s*=\s*"[^"]*",\s*"([^"]+\.csproj)"/gim)) written.push(m[1]);
  }
  return /** @type {string[]} */ (written.map((w) => repoPathOf(base, w)).filter(Boolean));
}

/**
 * The `.csproj` paths a project file's `<ProjectReference Include=…>` items name, as
 * repository paths. Pure.
 * @param {string} rel The project file's repository path. @param {string} text
 * @returns {string[]}
 */
function projectReferences(rel, text) {
  const dir = projectDirOf(rel);
  /** @type {string[]} */
  const out = [];
  for (const m of text.matchAll(/<ProjectReference\b[^>]*\bInclude\s*=\s*"([^"]+)"/gi)) {
    const p = repoPathOf(dir, m[1]);
    if (p) out.push(p);
  }
  return out;
}

// How long the editor's probe waits for the C# extension to finish loading the projects, in
// milliseconds, from the start of the load (`createCsharpProvider`: one load across analyses).
// C0b: the corpus solution loaded in 19–25 s in the harness, ~4 s after a ~20 s server start in
// VS Code. Exhaustion: that analysis uses the syntax index, with a note; later ones fall back at
// once until the load settles or the server reports a state change.
const PROBE_DEADLINE_MS = 90000;
const NO_HIERARCHY_NOTE = 'no answer from a C# call hierarchy: callers from syntax';

// The C# extension's server states (`exports.experimental.languageServerEvents
// .onServerStateChange`, its `ServerState`): 0 stopped, 1 started, 2 loading the projects
// (the solution or projects were opened again: a start, a solution switch, a project change),
// 3 projects loaded. Only 3 is a state whose answers are whole (C0b: partial while loading).
const SERVER_STATE_LOADED = 3;

/**
 * The C# extension's server state as its events last reported it, for the life of the
 * extension host (one subscription, never disposed: the C# extension's emitter lives as long).
 * `changes` counts the events, so a positive probe is trusted only while no event came after
 * it (`createCsharpProvider`). `state` is null until the first event: the extension reports
 * none after the load it is in, so `initializationFinished()` answers then.
 */
function createServerStateTracker() {
  /** @type {number|null} */
  let state = null;
  let changes = 0;
  let subscribed = false;
  /** @type {Array<() => void>} */
  let waiting = [];
  /** @type {Array<() => void>} told on each move into "loaded" (`onLoaded`); kept for the tracker's life */
  const loadedListeners = [];
  const tracker = {
    get state() { return state; },
    get changes() { return changes; },
    /** @param {number} s */
    note(s) {
      const wasLoaded = state === SERVER_STATE_LOADED;
      state = s;
      changes++;
      const wake = waiting;
      waiting = [];
      for (const w of wake) w();
      if (s === SERVER_STATE_LOADED && !wasLoaded) {
        for (const l of loadedListeners) { try { l(); } catch { /* a listener's failure is its own */ } }
      }
    },
    /**
     * Calls `listener` each time the server reports "loaded" after any other state (or as
     * its first state): a load or reload ended. Never unsubscribed (the providers that listen
     * live as long as the tracker).
     * @param {() => void} listener
     */
    onLoaded(listener) { loadedListeners.push(listener); },
    /** @param {any} exports The C# extension's exports. */
    subscribe(exports) {
      const events = exports && exports.experimental && exports.experimental.languageServerEvents;
      if (subscribed || !events || typeof events.onServerStateChange !== 'function') return;
      subscribed = true;
      events.onServerStateChange((/** @type {any} */ e) => { if (e && typeof e.state === 'number') tracker.note(e.state); });
    },
    /**
     * Resolves when the projects are loaded: `initialLoad()` (the extension's one-shot
     * `initializationFinished()`) while no state was reported or the last was "loaded",
     * else at the next "loaded" event. Callers bound it with a deadline.
     * @param {() => Promise<unknown>} initialLoad
     */
    async loaded(initialLoad) {
      if (state === null || state === SERVER_STATE_LOADED) await initialLoad();
      while (state !== null && state !== SERVER_STATE_LOADED) await new Promise((resolve) => { waiting.push(() => resolve(undefined)); });
    },
  };
  return tracker;
}

// The editor's tracker (owner: this module, for the extension host's life).
const editorServerState = createServerStateTracker();

/**
 * Whether the editor's C# call hierarchy can be trusted now (C-D3 (a) as C0b changed it):
 * Microsoft's C# extension (`ms-dotnettools.csharp`) is installed and active (an installed
 * extension that is not active is activated: S6) and its `initializationFinished()` resolved
 * within `deadlineMs` (the projects are loaded; before that, answers are partial) and, once its
 * server reported a state, that state is "loaded" (else the next "loaded" within the deadline:
 * a reload after the first load). Subscribes `tracker` to the extension's state events. The
 * wait races `signal`: an aborted one rejects with `AnalysisCancelledError` (never "no").
 * Otherwise never rejects. Outside VS Code (no `getExtension` given and no `vscode`): not available.
 * @param {number} [deadlineMs]
 * @param {ReturnType<typeof createServerStateTracker>} [tracker]
 * @param {{ getExtension?: (id: string) => any, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
async function editorCsharpProbe(deadlineMs = PROBE_DEADLINE_MS, tracker = editorServerState, { getExtension, signal } = {}) {
  const r = await raceLoad(editorCsharpLoad(tracker, { getExtension }), deadlineMs, signal);
  return r === LOAD_TIMED_OUT ? { ok: false, reason: timedOutReason(deadlineMs) } : r;
}

/**
 * The editor's C# project load, with no deadline and no signal (S6/M2: the provider keeps one
 * for as long as it runs, across analyses): the C# extension activated if it is not, its
 * `initializationFinished()`, then the tracker's "loaded" (`tracker.loaded`). Never rejects.
 * @param {ReturnType<typeof createServerStateTracker>} [tracker]
 * @param {{ getExtension?: (id: string) => any }} [options]
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 */
async function editorCsharpLoad(tracker = editorServerState, { getExtension } = {}) {
  /** @type {(id: string) => any} */
  let lookup = /** @type {(id: string) => any} */ (getExtension);
  if (!getExtension) {
    // By name, so the typecheck (no vscode types here) and the CLI never load it.
    const editorModule = 'vscode';
    try { lookup = require(editorModule).extensions.getExtension; } catch { return { ok: false, reason: 'not in the editor' }; }
  }
  const ext = lookup('ms-dotnettools.csharp');
  if (!ext) return { ok: false, reason: 'the C# extension (ms-dotnettools.csharp) is not installed' };
  try {
    if (!ext.isActive) await ext.activate();
    if (!ext.exports || typeof ext.exports.initializationFinished !== 'function') return { ok: false, reason: 'the C# extension is not active' };
    tracker.subscribe(ext.exports);
    await tracker.loaded(() => Promise.resolve(ext.exports.initializationFinished()));
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `the C# extension's server did not finish loading the projects (${e && /** @type {any} */ (e).message})` };
  }
}

// `raceLoad`'s answer when its deadline came first.
const LOAD_TIMED_OUT = Symbol('timed out');
/** @param {number} ms */
const timedOutReason = (ms) => `the C# extension's server did not finish loading the projects (the C# project load timed out after ${ms} ms)`;

/**
 * One analysis' wait on a load (`editorCsharpLoad`) that outlives it: the load's answer, or
 * LOAD_TIMED_OUT after `ms`; an aborted `signal` rejects with `AnalysisCancelledError` (the
 * load keeps running). The timer and the listener are removed either way.
 * @template T
 * @param {Promise<T>} load never rejects
 * @param {number} ms
 * @param {AbortSignal|undefined} signal
 * @param {import('../../engine/clock').Clock} [clock]
 * @returns {Promise<T|typeof LOAD_TIMED_OUT>}
 */
function raceLoad(load, ms, signal, clock = require('../../engine/clock').realClock) {
  const { throwIfCancelled, AnalysisCancelledError } = require('../../engine/cancellation');
  try { throwIfCancelled(signal); } catch (e) { return Promise.reject(e); }
  return new Promise((resolve, reject) => {
    const onAbort = () => { done(); reject(new AnalysisCancelledError()); };
    const timer = clock.setTimeout(() => { done(); resolve(LOAD_TIMED_OUT); }, Math.max(0, ms));
    function done() {
      clock.clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    load.then((r) => { done(); resolve(r); });
  });
}

// The reason when an earlier analysis's wait for the projects is still going (S6).
const STILL_LOADING_REASON = 'the C# extension is still loading the projects';
const SERVER_LABEL = 'the C# language server (Roslyn)';

/**
 * The first method or constructor in `symbols`, in source order, searching into types (the
 * outline lists a member as its type's child; namespaces are not listed) but not into a
 * member's own children.
 * @param {import('../types').ServerSymbol[]} symbols
 * @returns {import('../types').ServerSymbol|null}
 */
function firstCallable(symbols) {
  const { KIND } = require('./outline');
  for (const symbol of symbols) {
    if (symbol.kind === KIND.METHOD || symbol.kind === KIND.CONSTRUCTOR) return symbol;
    if (symbol.kind === KIND.CLASS || symbol.kind === KIND.STRUCT || symbol.kind === KIND.INTERFACE || symbol.kind === KIND.ENUM) {
      const inner = firstCallable(symbol.children || []);
      if (inner) return inner;
    }
  }
  return null;
}

/**
 * C#'s provider. `probe`: whether the environment's C# call hierarchy answers (the editor's:
 * `editorCsharpProbe`); a positive answer is kept while the server reports no state change
 * (`serverChanges`, the tracker's count), a negative one is asked again at the next analysis.
 * A state change after it (a restart, the projects loaded again) makes the next analysis ask
 * again, and the editor's caller answers given meanwhile incomplete (SERVER_CHANGED_REASON).
 *
 * The wait (S6, M2 of the PR 2 review): `load` (the editor's: `editorCsharpLoad`, no deadline)
 * is started once and kept by this provider across analyses; each analysis races it with its
 * own signal and what is left of the load's deadline (`deadlineMs` from its start). An aborted
 * analysis leaves it running; the next one waits only for the rest of the deadline, and once
 * the deadline has passed falls back at once (STILL_LOADING_REASON) until the load settles (a
 * yes is used while no state change came after it; a no is asked again) or the server reports
 * a state change after the deadline passed (a new load). A state change while the load is
 * pending within its deadline never starts another (S1 of the PR 2 fixes review).
 * `onServerLoaded` (the editor's: the tracker's `onLoaded`) subscribes to each load's end.
 * @param {{ load?: () => Promise<{ ok: true } | { ok: false, reason: string }>, serverChanges?: () => number, deadlineMs?: number, clock?: import('../../engine/clock').Clock, onServerLoaded?: (fn: () => void) => void }} [options]
 * @returns {import('../types').LanguageProvider}
 */
function createCsharpProvider({
  load = () => editorCsharpLoad(), serverChanges = () => editorServerState.changes, deadlineMs = PROBE_DEADLINE_MS,
  clock = require('../../engine/clock').realClock, onServerLoaded = (/** @type {() => void} */ fn) => editorServerState.onLoaded(fn),
} = {}) {
  // The tracker's count when the probe last answered yes; null: not trusted.
  /** @type {number|null} */
  let readyAt = null;
  const ready = () => readyAt !== null && readyAt === serverChanges();
  // The reason of the probe's last answer when it was no, else null (also before any probe).
  /** @type {string|null} */
  let lastProbeNo = null;
  /**
   * The load (owner: this provider, until an analysis uses its answer or a state change
   * replaces it). `settled`: its answer, with the tracker's count then (`settledAt`);
   * `timedOutAt`: the count when an analysis first found it past its deadline, else null.
   * @typedef {{ ok: true } | { ok: false, reason: string }} ProbeAnswer
   * @type {{ promise: Promise<ProbeAnswer>, deadlineAt: number, settled: ProbeAnswer|null, settledAt: number, timedOutAt: number|null }|null}
   */
  let wait = null;
  // The editor's services of the latest analysis that reached `prepare` (owner: the session's
  // resolver; this provider only resets them). When a C# load ends they are told
  // `expectReload()`: a warm-up that ran during the load was answered by a server still
  // loading, so it proves nothing about the loaded projects, and the next caller queries wait
  // for the load again (one probe, the others waiting). Read when the load ends, not when it
  // started (review N1: a settings change may have built another resolver meanwhile). The
  // services are shared by every language and a reload resets every server's load wait, so a
  // C# load ending also puts TypeScript or Go queries back into it for a moment (review N2):
  // their first query answers at once and ends it, a small cost kept for one rule.
  /** @type {{ expectReload?: () => void }|null} */
  let lastServices = null;
  const serverLoaded = () => { if (lastServices && typeof lastServices.expectReload === 'function') lastServices.expectReload(); };
  // Review S3: a reload that begins after an analysis found the probe still trusted (a
  // checkout, a .csproj edit) ends with the tracker's "loaded", which no wait of ours follows.
  onServerLoaded(serverLoaded);
  const startWait = () => {
    const deadlineAt = clock.now() + deadlineMs;
    const promise = Promise.resolve().then(load)
      .catch((e) => /** @type {ProbeAnswer} */ ({ ok: false, reason: `the C# extension's server did not finish loading the projects (${e && /** @type {any} */ (e).message})` }))
      .then((r) => {
        w.settled = r; w.settledAt = serverChanges();
        if (r.ok) serverLoaded();
        return r;
      });
    /** @type {NonNullable<typeof wait>} */
    const w = { promise, deadlineAt, settled: null, settledAt: 0, timedOutAt: null };
    wait = w;
    return w;
  };
  /**
   * @param {AbortSignal|undefined} signal
   * @param {import('../types').PrepareContext['report']} report told when this call waits on the load
   * @returns {Promise<ProbeAnswer>}
   */
  async function askProbe(signal, report) {
    let w = wait;
    if (w && w.settled) {
      // Settled while no analysis waited: a yes is used while no state change came after it.
      wait = null;
      if (w.settled.ok && w.settledAt === serverChanges()) return w.settled;
      w = null;
    } else if (w && w.timedOutAt !== null && w.timedOutAt !== serverChanges()) {
      // Past its deadline, and a state change since it was seen past it: a new load. A state
      // change while it is pending (the server starting and loading, S6) does not replace
      // it: its own `tracker.loaded` follows the events to the next "loaded" (S1).
      w = null;
    }
    if (!w) w = startWait();
    const pending = w;
    const timedOut = () => { if (pending.timedOutAt === null) pending.timedOutAt = serverChanges(); };
    const left = w.deadlineAt - clock.now();
    if (left <= 0) { timedOut(); return { ok: false, reason: STILL_LOADING_REASON }; }
    // The reviewer sees no rows while this waits: the session shows a ticking notice.
    report({ phase: 'server-wait', label: SERVER_LABEL, note: `(callers from the syntax index after ${Math.ceil(left / 1000)} s)` });
    const r = await raceLoad(w.promise, left, signal, clock).finally(() => report({ phase: 'server-wait', done: true }));
    if (r === LOAD_TIMED_OUT) { timedOut(); return { ok: false, reason: timedOutReason(deadlineMs) }; }
    if (wait === w) wait = null;
    return r;
  }
  /**
   * The editor's path (C5): the changed members from the outline, as `prepareSyntactic`, with
   * the environment's resolver (Roslyn's call hierarchy plus ./editor-extras.js). When the
   * probe says the C# call hierarchy cannot be trusted, `prepareSyntactic` with a note.
   * @param {import('../types').PrepareContext} ctx
   * @returns {Promise<import('../types').PreparedLanguage>}
   */
  async function prepare(ctx) {
    if (!ctx.hooks.services || !ctx.hooks.makeResolver) return prepareSyntactic(ctx);
    lastServices = /** @type {any} */ (ctx.hooks.services);
    if (!ready()) {
      readyAt = null;
      const answer = await askProbe(ctx.signal, ctx.report);
      require('../../engine/cancellation').throwIfCancelled(ctx.signal);
      lastProbeNo = answer.ok ? null : answer.reason;
      if (answer.ok) readyAt = serverChanges();
      else {
        ctx.warnings.push(`${NO_HIERARCHY_NOTE} (${answer.reason})`);
        return prepareSyntactic(ctx);
      }
    }
    const { csharpOutline } = require('./outline');
    /** @type {import('../types').LanguageServices} */
    const services = /** @type {any} */ ({
      available: async () => ({ ok: true }),
      // Symbols come from the outline (C-D3/C-D4); callers are asked on the head side only.
      documentSymbols: async (/** @type {import('../types').DocRef} */ doc) => csharpOutline(/** @type {string} */ (doc.text), { fileName: path.basename(doc.file) }),
    });
    return require('../server-symbols').prepareFromServerSymbols({ ...ctx, hooks: { ...ctx.hooks, services } }, csharpSpec());
  }
  /**
   * Where the editor's Roslyn is warmed (src/session/readiness.js): the first method or
   * constructor of the first changed C# file, from the outline of its text on disk (C-D3:
   * symbols never come from Roslyn). Null, with one log line, when there are no services or
   * the last probe answered no.
   * @type {NonNullable<import('../types').LanguageProvider['warmUpTarget']>}
   */
  async function warmUpTarget({ repo, files, services, log }) {
    if (!services) { log('warm-up: C# skipped — the editor offers no language services'); return null; }
    if (lastProbeNo !== null) { log(`warm-up: C# skipped — ${lastProbeNo}`); return null; }
    const file = path.join(repo, files[0]);
    let text;
    try { text = require('fs').readFileSync(file, 'utf8'); } catch (e) {
      log(`warm-up: C# skipped — ${files[0]} could not be read (${e && /** @type {any} */ (e).code})`);
      return null;
    }
    const { csharpOutline } = require('./outline');
    const first = firstCallable(csharpOutline(text, { fileName: path.basename(file) }) || []);
    return first ? { file, pos: first.selectionRange.start } : null;
  }
  return Object.freeze({
    ...csharpRules,
    needsServer: true,
    prepare,
    prepareSyntactic,
    /** @type {NonNullable<import('../types').LanguageProvider['editorCallers']>} */
    // `serverSteady`: no server state change since the probe said yes (true before any probe:
    // the harness and the tests make the extras without one).
    // `loadKey`: the load the probe trusted (its count), so the load check (review S6) runs once
    // per load; null before any probe (the harness, the tests): no check.
    editorCallers: ({ trace, repoRoot, csharpIndex, services }) => require('./editor-extras').createCsharpEditorExtras({
      trace, repoRoot, serverSteady: () => readyAt === null || readyAt === serverChanges(), services: services || null, loadKey: () => readyAt,
      ...(csharpIndex !== undefined ? { indexOf: async () => csharpIndex } : {}),
    }),
    // The session's syntax-index workers (./editor-extras.js `sessionIndex`), ended with the session.
    dispose: () => require('./editor-extras').disposeSessionIndexes(),
    serverLabel: SERVER_LABEL,
    warmUpTarget,
  });
}

const csharpProvider = createCsharpProvider();

module.exports = {
  csharpProvider, createCsharpProvider, editorCsharpProbe, editorCsharpLoad, csharpSpec, collectCsharpSymbols, pairCsharpOverloads, renderCsharpSymbolSig,
  prepareSyntactic, indexRepository, indexRepositoryWithin, projectFacts, csharpProjectDir, NOT_SOURCE_DIRS, PROBE_DEADLINE_MS, NO_HIERARCHY_NOTE, STILL_LOADING_REASON,
  createServerStateTracker, SERVER_STATE_LOADED,
};
