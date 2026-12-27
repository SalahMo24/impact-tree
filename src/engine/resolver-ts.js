'use strict';
const fs = require('fs');
const path = require('path');
const { createInheritanceFilter } = require('./inheritance');
const { isTestFile } = require('./diff');
const { makeCqrsEdges } = require('./edges-cqrs');
const { makeJsxEdges } = require('./edges-jsx');
const { findValueUse } = require('./value-uses');
const { CALLER_CODES } = require('./reason-codes');

// TS reports top-level/global-scope callers (a bare `it(...)` body) with the file path
// as the item name. Render something a human can read.
function labelOf(item) {
  const name = item.name && item.name.includes('/') ? path.basename(item.name) : item.name;
  return item.containerName ? `${item.containerName}.${name}` : name;
}

// Own-LanguageService resolver. Used by the CLI and by the deferred no-checkout PR mode.
// The extension uses resolver-vscode.js instead, which reuses the editor's TS server.
// Options the TypeScript server applies to a jsconfig.json before reading it. Without
// them a jsconfig project compiles no `.js` file at all.
const JSCONFIG_DEFAULTS = { allowJs: true, maxNodeModuleJsDepth: 2, allowSyntheticDefaultImports: true, skipLibCheck: true, noEmit: true };

// Options for files no config claims: the TypeScript server's inferred-project defaults
// and VS Code's `js/ts.implicitProjectConfig` (ESNext modules, ES2020, no checkJs).
// Module resolution is set explicitly: ESNext alone would select Classic resolution,
// which ignores package.json and node_modules.
function inferredOptions(ts) {
  return {
    ...JSCONFIG_DEFAULTS,
    allowNonTsExtensions: true,
    checkJs: false,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Node10 || ts.ModuleResolutionKind.NodeJs,
    target: ts.ScriptTarget.ES2020,
  };
}

/**
 * @param {string} componentDir Directory of the project's config file, or the repository
 *   root for an inferred project.
 * @param {object} [opts]
 * @param {string} [opts.tsconfig='tsconfig.json'] Config file name in `componentDir`;
 *   `jsconfig.json` gets the TypeScript server's JavaScript defaults.
 * @param {string[]} [opts.inferredFiles] Absolute paths of files no config claims. When
 *   given, `componentDir` has no config: these files form one project with
 *   `inferredOptions`, and project references and consumers do not apply.
 * @returns {object|null} `null` when no project could be loaded.
 */
/**
 * One document registry per TypeScript module for the whole process, which never releases
 * TypeScript's own library files (lib.*.d.ts). Every analysis otherwise parses those again
 * (lib.dom.d.ts alone is ~2 MB); they never change while the process runs. Project files are
 * released as before, so a disposed service still frees them.
 * Owner: this module. Lifetime: the process. Size: the lib files of each compiler-settings key in use.
 * @type {WeakMap<any, any>}
 */
const sharedRegistries = new WeakMap();
function sharedRegistry(ts) {
  if (sharedRegistries.has(ts)) return sharedRegistries.get(ts);
  const real = ts.createDocumentRegistry(ts.sys.useCaseSensitiveFileNames);
  const libDir = path.dirname(ts.getDefaultLibFilePath({})).toLowerCase() + path.sep.toLowerCase();
  const isLib = (/** @type {string} */ f) => String(f).toLowerCase().replace(/\//g, path.sep).startsWith(libDir);
  const registry = {
    ...real,
    releaseDocument: (/** @type {any[]} */ ...a) => (isLib(a[0]) ? undefined : real.releaseDocument(...a)),
    releaseDocumentWithKey: (/** @type {any[]} */ ...a) => (isLib(a[0]) ? undefined : real.releaseDocumentWithKey(...a)),
  };
  sharedRegistries.set(ts, registry);
  return registry;
}

function createTsResolver(ts, componentDir, { tsconfig = 'tsconfig.json', testTsconfig = 'tsconfig.test.json', filterInherited = true, repoRoot = null, workspaceGraph = null, servicePool = null, inferredFiles = null } = {}) {
  // Classified relative to the repo: an absolute path put every caller of a repo that
  // happens to live under some `.../tests/...` directory into the test bucket.
  const isTest = (f) => isTestFile(repoRoot || componentDir, f);
  const services = [];
  const prodServices = [];
  // A solution-style tsconfig (`"files": []` plus `references`, the Vite and Nx
  // default) compiles nothing itself; the code lives in the projects it references.
  const configsFrom = (full) => {
    const out = [];
    const seen = new Set();
    const walk = (cfgPath) => {
      if (seen.has(cfgPath) || !fs.existsSync(cfgPath)) return;
      seen.add(cfgPath);
      const raw = ts.readConfigFile(cfgPath, ts.sys.readFile);
      if (!raw.config) return;
      const existing = path.basename(cfgPath) === 'jsconfig.json' ? JSCONFIG_DEFAULTS : undefined;
      const parsed = ts.parseJsonConfigFileContent(raw.config, ts.sys, path.dirname(cfgPath), existing, cfgPath);
      if (parsed.fileNames.length || !(parsed.projectReferences || []).length) out.push(parsed);
      for (const ref of parsed.projectReferences || []) {
        const target = ts.resolveProjectReferencePath ? ts.resolveProjectReferencePath(ref) : ref.path;
        walk(fs.existsSync(target) && fs.statSync(target).isDirectory() ? path.join(target, 'tsconfig.json') : target);
      }
    };
    walk(full);
    return out;
  };
  const ownConfig = path.join(componentDir, tsconfig);
  const consumers = repoRoot && !inferredFiles
    ? (workspaceGraph || require('./workspace-projects').workspaceProjects(ts, repoRoot)).consumers(ownConfig)
    : [];
  const configPaths = inferredFiles ? [] : [ownConfig, path.join(componentDir, testTsconfig),
    ...consumers.flatMap(c => [c, path.join(path.dirname(c), testTsconfig)])];
  const projects = [];
  for (const full of configPaths) {
    if (!fs.existsSync(full)) continue;
    for (const parsed of configsFrom(full)) {
      projects.push({ parsed, configPath: parsed.options.configFilePath || full, test: path.basename(full) === testTsconfig });
    }
  }
  if (inferredFiles && inferredFiles.length) {
    // Not a file on disk: a key that cannot collide with a real config in the pool.
    projects.push({
      parsed: { options: inferredOptions(ts), fileNames: inferredFiles, projectReferences: [] },
      configPath: path.join(componentDir, '<inferred project>'), test: false,
    });
  }
  const loaded = new Set();
  for (const { parsed, configPath, test } of projects) {
    if (loaded.has(configPath)) continue;
    loaded.add(configPath);
    const poolKey = `${ts.version}:${configPath}`;
    if (servicePool?.services.has(poolKey)) {
      const svc = servicePool.services.get(poolKey);
      services.push(svc);
      if (!test) prodServices.push(svc);
      continue;
    }
    const files = parsed.fileNames;
    // Defect fix: a constant version made the service cache file contents forever —
    // correct for a batch run, wrong the moment anything edits a file (the MCP server keeps
    // these services between tool calls). A file's version is its mtime.
    //
    // Before every call TypeScript asks the host whether its program is up to date: without
    // `getProjectVersion` that is one version, so one `statSync`, per program file per call
    // (1.1 M stats, a quarter of a large CLI run). So the mtimes are read once and kept, and
    // `getProjectVersion` re-checks them at most once per event-loop turn: the first call
    // of a turn stats every file the service has asked about and moves the epoch when any
    // mtime moved; TypeScript then re-validates the program and re-reads the edited files,
    // and skips the check while the epoch stands. A synchronous stretch of queries (a CLI
    // walk) therefore sees one snapshot, as the caller cache below already assumes; a
    // long-lived service (MCP) sees an edit at its next call after the loop has turned.
    // No clock decides anything: the boundary is the next turn, not a duration.
    // Not seen without a version change: files created after the program was built that an
    // import would now resolve to (the root file list is fixed at construction anyway).
    const versions = new Map();
    const statVersion = (f) => {
      try { return String(fs.statSync(f).mtimeMs); } catch { return versions.get(f) || '0'; }
    };
    const versionOf = (f) => {
      let v = versions.get(f);
      if (v === undefined) { v = statVersion(f); versions.set(f, v); }
      return v;
    };
    let epoch = 0;
    let checkedThisTurn = false;
    const projectVersion = () => {
      if (checkedThisTurn) return String(epoch);
      checkedThisTurn = true;
      // wall-clock: next-turn — re-check the mtimes once the current turn is over
      const t = setTimeout(() => { checkedThisTurn = false; }, 0);
      if (t && typeof t.unref === 'function') t.unref();
      let moved = false;
      for (const [f, v] of versions) {
        const now = statVersion(f);
        if (now !== v) { versions.set(f, now); moved = true; }
      }
      if (moved) epoch++;
      return String(epoch);
    };
    const svc = ts.createLanguageService({
      getProjectVersion: projectVersion,
      getScriptFileNames: () => files,
      getScriptVersion: versionOf,
      getScriptSnapshot: (f) => (fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8')) : undefined),
      getCurrentDirectory: () => path.dirname(configPath),
      getCompilationSettings: () => parsed.options,
      getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
      realpath: ts.sys.realpath, fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
    }, sharedRegistry(ts));
    servicePool?.services.set(poolKey, svc);
    services.push(svc);
    if (!test) prodServices.push(svc);
  }
  if (!services.length) return null;
  // Whether `ls`'s project contains `file`. A project that does not (a solution-style root
  // tsconfig that only lists references, a tsconfig for another folder) cannot hold a caller
  // of it, and its service throws "Could not find source file" when asked: that is not a
  // failed query, so the loops below skip such a project instead of counting the throw.
  const holds = (ls, file) => {
    try { return !!ls.getProgram().getSourceFile(file); } catch { return false; }
  };
  const inProgram = (file) => services.some((ls) => holds(ls, file));

  // definition/reference primitives the CQRS provider needs, backed by the same services
  const cqrs = makeCqrsEdges(ts, {
    isTestPath: isTest,
    async definitionAt(file, offset) {
      for (const ls of services) {
        let defs = [];
        try { defs = ls.getDefinitionAtPosition(file, offset) || []; } catch { defs = []; }
        const d = defs.find((x) => x.fileName && x.textSpan);
        if (d) return { file: d.fileName, offset: d.textSpan.start };
      }
      return null;
    },
    async referencesTo(file, offset) {
      const out = [];
      const seen = new Set();
      for (const ls of services) {
        let refs = [];
        try { refs = ls.findReferences(file, offset) || []; } catch { refs = []; }
        for (const r of refs) for (const x of r.references) {
          const id = `${x.fileName}#${x.textSpan.start}`;
          if (seen.has(id)) continue;
          seen.add(id);
          out.push({ file: x.fileName, offset: x.textSpan.start });
        }
      }
      return out;
    },
  });

  // Cache: caller answers. Owner: this resolver, created by one `analyze()` run per
  // project and dropped with it. Key: target file#position and whether test projects
  // were searched; the repository, TypeScript version and project configs are fixed by
  // the resolver's construction, and files do not change during a run. Invalidation:
  // none within a run; an answer from a query that threw is never stored. Disposal: the
  // map is garbage with the resolver; `dispose()` releases the language services unless
  // the run's service pool owns them.
  const cache = new Map();
  const stats = { incomingCalls: 0, incomingMs: 0, refCalls: 0, refMs: 0, cacheHits: 0, cqrsEdges: 0, inheritedDropped: 0, pathEdgeQueries: 0 };
  // Same over-report the extension sees: both ask the TypeScript call hierarchy.
  const inherited = filterInherited ? createInheritanceFilter(ts) : null;
  // Each query is a project-wide findReferences, so cost scales with program size and
  // with how common the symbol name is (`execute`, `write`). Skipping the test program
  // on deep walks roughly halves it; the extension avoids this entirely by being lazy.
  // Returns { callers, failed }. `failed` means a service threw, so `callers` may be
  // short; such an answer is never cached, and a later call asks again.
  function incomingSync(file, pos, withTests = true) {
    const key = `${withTests ? 'A' : 'P'}${file}#${pos}`;
    if (cache.has(key)) { stats.cacheHits++; return cache.get(key); }
    // wall-clock: log-only — query time summed into stats, which nothing decides on
    const t = Date.now();
    stats.incomingCalls++;
    const seen = new Map();
    const use = withTests ? services : prodServices;
    let failed = false;
    for (const ls of use) {
      if (!holds(ls, file)) continue;
      let calls = [];
      try { calls = ls.provideCallHierarchyIncomingCalls(file, pos) || []; } catch { failed = true; calls = []; }
      for (const c of calls) {
        const id = `${c.from.file}#${c.from.selectionSpan.start}`;
        if (!seen.has(id)) seen.set(id, {
          label: labelOf(c.from), file: c.from.file, pos: c.from.selectionSpan.start,
          test: isTest(c.from.file), sites: c.fromSpans.length,
          callSites: [],
        });
        const row = seen.get(id);
        for (const sp of c.fromSpans) if (!row.callSites.some(s => s.start === sp.start && s.end === sp.start + sp.length)) {
          row.callSites.push({ start: sp.start, end: sp.start + sp.length });
        }
        row.sites = row.callSites.length;
      }
    }
    let out = [...seen.values()];
    if (inherited && out.length) {
      const { kept, dropped } = inherited.filterAt(file, pos, out);
      stats.inheritedDropped += dropped;
      out = kept;
    }
    // wall-clock: log-only — query time summed into stats
    stats.incomingMs += Date.now() - t;
    const answer = { callers: out, failed };
    if (!failed) cache.set(key, answer);
    return answer;
  }

  // Defect fix: a function passed as a value (`dataSource.transaction(fn)`) is referenced
  // but never *called*, so call hierarchy returns nothing. That is unknown, not uncovered.
  // `failed` means a service threw, so `count` may be short.
  function referenceCount(file, pos) {
    // wall-clock: log-only — reference time summed into stats
    const t = Date.now(); stats.refCalls++;
    let count = 0;
    let failed = false;
    for (const ls of services) {
      if (!holds(ls, file)) continue;
      let refs = [];
      try { refs = ls.findReferences(file, pos) || []; } catch { failed = true; refs = []; }
      for (const r of refs) count += r.references.filter((x) => !x.isDefinition).length;
    }
    // wall-clock: log-only — reference time summed into stats
    stats.refMs += Date.now() - t;
    return { count, failed };
  }

  // Cache: command-bus callers of one handler. Owner, invalidation and disposal as for
  // `cache` above. Key: file#position; it holds callers with and without tests, which
  // `withCqrs` filters per call, so the test flag is not part of the key.
  const cqrsCache = new Map();
  // Returns { callers, failed, reason, code }; `failed` is true when any underlying query threw
  // or a command's handler lookup found nothing, and `reason` (`code`) then says which.
  async function withCqrs(file, pos, withTests) {
    // for a handler's execute(), the interface-derived callers are all false positives
    const handler = cqrs.isHandlerExecute(file, pos);
    const { callers: base, failed: hierarchyFailed } = handler ? { callers: [], failed: false } : incomingSync(file, pos, withTests);
    const key = `${file}#${pos}`;
    let found = cqrsCache.get(key);
    let failed = hierarchyFailed;
    let reason = hierarchyFailed ? 'query-failed' : undefined;
    let code = hierarchyFailed ? CALLER_CODES.QUERY_FAILED : undefined;
    if (found === undefined) {
      try {
        found = await cqrs.extraCallers(file, pos);
        if (!found.unresolved.length) cqrsCache.set(key, found); // a failed lookup is retried, not remembered
        stats.cqrsEdges += found.callers.length;
      } catch { found = { callers: [], unresolved: [] }; failed = true; reason = 'query-failed'; code = CALLER_CODES.QUERY_FAILED; }
    }
    const { callers: extra, unresolved } = found;
    if (unresolved.length && !reason) { reason = `command lookup failed for ${unresolved.join(', ')}`; code = CALLER_CODES.COMMAND_LOOKUP_FAILED; }
    if (unresolved.length) failed = true;
    if (!extra.length) return { callers: base, failed, reason, code };
    if (handler) stats.cqrsSuppressed = (stats.cqrsSuppressed || 0) + 1;
    const seen = new Set(base.map((c) => `${c.file}#${c.pos}`));
    const merged = base.slice();
    for (const e of extra) {
      if (seen.has(`${e.file}#${e.pos}`)) continue;
      if (!withTests && e.test) continue;
      merged.push(e);
    }
    return { callers: merged, failed, reason, code };
  }

  /**
   * @param {string} file @param {number} pos
   * @returns {{ refs: Array<{ file: string, start: number, end: number }>, failed: boolean }}
   */
  function referencesOf(file, pos) {
    const seen = new Map();
    let failed = false;
    for (const ls of services) {
      if (!holds(ls, file)) continue;
      let found = [];
      try { found = ls.findReferences(file, pos) || []; } catch { failed = true; found = []; }
      for (const r of found) {
        for (const x of r.references) {
          if (x.isDefinition) continue;
          const key = `${x.fileName}#${x.textSpan.start}`;
          if (!seen.has(key)) seen.set(key, { file: x.fileName, start: x.textSpan.start, end: x.textSpan.start + x.textSpan.length });
        }
      }
    }
    return { refs: [...seen.values()], failed };
  }

  // JSX handler edges for the impact walk, over the same services. Owner: this resolver,
  // with its parsed files and answers (see makeJsxEdges); garbage with the resolver.
  const jsx = makeJsxEdges(ts, {
    isTestPath: isTest,
    readText: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } },
    async referencesTo(file, pos) {
      // wall-clock: log-only — reference time summed into stats
      const t = Date.now();
      stats.refCalls++;
      const found = referencesOf(file, pos);
      // wall-clock: log-only — reference time summed into stats
      stats.refMs += Date.now() - t;
      return found.failed ? { ...found, reason: 'a references query failed: uses may be missing' } : found;
    },
  });

  return {
    kind: 'typescript-languageservice',
    async incoming(file, pos, withTests = true) { return (await withCqrs(file, pos, withTests)).callers; },
    /** @returns {Promise<import('./caller-contract').CallerState>} */
    async callerState(file, pos, { isConstructor = false } = {}) {
      const { callers, failed, reason, code } = await withCqrs(file, pos, true);
      const failure = { reason: reason || 'query-failed', codes: [code || CALLER_CODES.QUERY_FAILED] };
      // A service that threw may have hidden callers, so even a found list is incomplete.
      if (callers.length) {
        return failed
          ? { state: 'resolved', callers, complete: false, ...failure }
          : { state: 'resolved', callers, complete: true };
      }
      // No tsconfig includes this file, so no query could have found a caller. "none"
      // there claimed a function nobody calls; the truth is we did not look.
      if (!inProgram(file)) return { state: 'unknown', reason: 'not-in-program', codes: [CALLER_CODES.NOT_IN_PROGRAM], callers: [], complete: false };
      // A query that threw saw nothing; "no callers" would be a claim we cannot back.
      if (failed) return { state: 'unknown', ...failure, callers: [], complete: false };
      // A constructor with no `new X()` site is instantiated by the DI container.
      if (isConstructor) return { state: 'di', callers: [], complete: true };
      const refs = referenceCount(file, pos);
      if (refs.failed && refs.count === 0) return { state: 'unknown', reason: 'query-failed', codes: [CALLER_CODES.QUERY_FAILED], callers: [], complete: false };
      // References that are not calls (a function passed as a value) are a use we cannot follow.
      if (refs.count > 0) return { state: 'unknown', reason: 'referenced-as-value', codes: [CALLER_CODES.REFERENCED_AS_VALUE], callers: [], complete: false };
      return { state: 'none', callers: [], complete: true };
    },
    /** As `EditorCallerExtras.valueUse` (src/languages/types.js). */
    async valueUse(file, pos, skipFile) {
      const { refs, failed } = referencesOf(file, pos);
      if (failed) return { reason: 'its references could not be listed', codes: [CALLER_CODES.QUERY_FAILED] };
      return findValueUse(ts, refs, { isTestPath: isTest, skipFile, readText: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } } });
    },
    stats: () => stats,
    program: () => services[0].getProgram(),
    /**
     * Every reference to the symbol at `pos` (declarations excluded), from each language
     * service, de-duplicated. `failed` is true when a service threw: the list may be short.
     * @returns {{ refs: Array<{ file: string, start: number, end: number }>, failed: boolean }}
     */
    findReferences: referencesOf,
    /**
     * Walk-only edges for the impact walk (./edges-jsx.js): the functions that pass the
     * function at `pos` in a JSX attribute. Never merged into `incoming` or `callerState`.
     * @returns {Promise<import('./caller-contract').PathEdgesAnswer>}
     */
    async pathEdges(file, pos) {
      stats.pathEdgeQueries++;
      return jsx.pathEdges(file, pos);
    },
    dispose() { if (servicePool) return; services.forEach((s) => s.dispose && s.dispose()); },
  };
}
module.exports = { createTsResolver, inferredOptions, JSCONFIG_DEFAULTS };
