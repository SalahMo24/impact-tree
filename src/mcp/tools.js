// @ts-check
'use strict';

// The MCP tools of Impact Tree: facts about one analysed pull request (cards, callers,
// references, impact paths), checks an agent can run on its own answer, read access to the
// code at the PR's commits, and two write-back tools. Plain definitions over a finished
// analysis; src/mcp/server.js registers them with the MCP SDK. Nothing here reads standard
// input or output.
//
// Every answer that may be incomplete carries `complete` and `reasons` (docs/CODING_STYLE.md
// §1): `complete: false` means the list is a lower bound, and `reasons` says why. Results are
// kept under MAX_TEXT_CHARS; lists page with `page`/`pageSize`.
//
// Pure apart from reading files at the head (`readText`), running `git diff` for hunks
// (`diffOf`) and the caller searches of the live resolvers; all three are injectable.

const path = require('path');
const { z } = require('zod');
const { languageFor } = require('../languages');
const { ToolError, intArg, paged, fitObject, MAX_PAGE_SIZE, MAX_PAGE, DEFAULT_PAGE_SIZE } = require('./paging');
const { ERROR_CODES, LOCATION_CODES, CALLER_CODES, callerCodesOf } = require('../engine/reason-codes');
const {
  validateSubmission, checkEvidence, isRelativePath, lineStarts, escapeRe, MAX_LINE, IDENTIFIER,
  BEHAVIOUR_KINDS, MAX_WHAT_CHARS, MAX_ATTENTION,
} = require('../engine/agent-results');
const { makeEnv, impactOf, seamsOf, nameOf, hunkFor, callsFor } = require('../engine/card-env');
const { callerSearchFailedNow } = require('../engine/caller-contract');

// Lines one get_source call returns at most. Unit: lines.
const MAX_SOURCE_LINES = 400;
// search_code hits at most. Unit: matching lines.
const MAX_SEARCH_HITS = 200;
// Deadline for one `impact_paths` call. Unit: ms.
const QUERY_DEADLINE_MS = 10000;
// Caller rows shown by get_card's cards that may belong together and seams. Unit: items.
// list_cards with detail: members and entry points listed per card (more: get_card). Unit: items.
const MAX_DETAIL_MEMBERS = 40;
const MAX_DETAIL_ENTRIES = 8;
const MAX_HINTS_SHOWN = 15;
const MAX_SEAMS_SHOWN = 20;
const MAX_FILES_SHOWN = 30;

const NO_EDITOR_REASON = 'no editor connected: checked, not saved';

/**
 * The language of a source path, as far as callers are searched per language: the registry's
 * (by file name, so a directory above the repository never decides), 'ts' for TypeScript and
 * JavaScript.
 * @param {string} f
 * @returns {string|null}
 */
const langOf = (f) => {
  // Declaration files are TypeScript's (its rules leave them out of the changed files only).
  if (/\.d\.[cm]?ts$/.test(f)) return 'ts';
  const id = languageFor(path.basename(f))?.id ?? null;
  return id === 'typescript' ? 'ts' : id;
};

/**
 * @typedef {object} Unit One analysed project and its live caller resolver.
 * @property {string} component
 * @property {any} resolver
 * @property {string} [scopeNote]
 * @property {string[]} files Absolute paths of the project's changed files.
 */

/**
 * @typedef {object} ToolDef
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {z.ZodObject<any>} inputSchema
 * @property {{ readOnlyHint: boolean, destructiveHint: boolean, idempotentHint: boolean, openWorldHint: boolean }} annotations
 * @property {(args: any) => Promise<any>} run Runs after the SDK has checked `inputSchema`; still
 *   refuses what a schema cannot express (a path with `..`, a line that is not in the file).
 */

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// Submissions replace the earlier submission of the same kind for the same head: repeating one is safe.
const WRITE_BACK = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const pageShape = {
  page: z.number().int().min(1).max(MAX_PAGE).optional().describe('Page number, from 1.'),
  pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE).optional().describe(`Items per page (default ${DEFAULT_PAGE_SIZE}).`),
};
const locShape = {
  file: z.string().min(1).max(1024).describe('Repository-relative path of the file, as at the PR head.'),
  line: z.number().int().min(1).max(MAX_LINE).describe('1-based line holding the function name (its declaration).'),
  name: z.string().min(1).max(200).describe('The function or method name as written on that line (without its class).'),
};

/**
 * The tool set over one analysed PR.
 * @param {object} ctx
 * @param {string} ctx.repo Absolute repository root.
 * @param {any} ctx.result The analysis result (`--json` shape) with `impactPaths`.
 * @param {{ clusters: any[], sweeps?: any[], seams?: any[], hints?: any[], hintNotes?: string[] }} ctx.cards From `buildCards`.
 * @param {Unit[]} [ctx.units] Live resolvers.
 * @param {import('../engine/entry-points').EntryFacts} [ctx.facts]
 * @param {(abs: string) => string|null} [ctx.readText] Text of an absolute path at the head, or null.
 * @param {(relPath: string, oldPath: string|undefined) => string|null} [ctx.diffOf] Unified diff text of one file.
 * @param {string[]} [ctx.notes] Analysis-wide limits to report (startup caps).
 * @param {import('./code-source').CodeSource} [ctx.source] Code at the PR head and base, for
 *   get_source, list_files and search_code. The server always gives one; only the instance it
 *   builds for the tool definitions has none, and that one is never called.
 * @param {(kind: 'cards'|'callers', normalised: any, agent?: { model?: string }) => Promise<{ stored: boolean, reason?: string, errors?: string[] }>} [ctx.forward]
 *   `agent.model`: the model the agent says it is, for the editor's usage counts only.
 *   Hands a checked submission to the editor; absent when no editor is connected.
 * @param {AbortSignal} [ctx.signal] Stops a running `impact_paths` walk.
 */
function createImpactTools(ctx) {
  const env = makeEnv(ctx);
  /** @type {ToolDef[]} */
  const tools = [];
  addCardTools(tools, env);
  addLocationTools(tools, env);
  addCheckTools(tools, env);
  addCodeTools(tools, env);
  addSubmitTools(tools, env);
  return {
    tools,
    /** @param {string} name @param {any} args @returns {Promise<any|null>} null for an unknown tool */
    async call(name, args) {
      const tool = tools.find((t) => t.name === name);
      return tool ? tool.run(args || {}) : null;
    },
  };
}




/** @typedef {Parameters<typeof createImpactTools>[0]} ToolsCtx */
/** @typedef {Omit<import('../engine/card-env').CardEnv<ToolsCtx>, 'units'> & { units: Unit[] }} Env */

// ---------------------------------------------------------------------------------------
// Facts about cards and changes

/** @param {ToolDef[]} tools @param {Env} env */
function addCardTools(tools, env) {
  tools.push({
    name: 'list_cards', title: 'List cluster cards', annotations: READ_ONLY,
    description: 'The PR\'s changes grouped into cards (and repeated-edit sweeps). Per card: id, label, member count, caller stats, entry-point types its changes reach, and a seam summary. '
      + 'With detail: true, also each card\'s members (id, name, file, change kinds), its entry points, the cards it has seams with, and the cards that may belong together (mergeHints): usually enough to title, summarise and merge every card without get_card. Paged.',
    inputSchema: z.object({
      ...pageShape,
      detail: z.boolean().optional().describe('Add members, entry points, seams and the cards that may belong together (mergeHints) to each card (fewer calls than get_card per card).'),
    }).strict(),
    run: async (args) => {
      const items = env.allCards.map((c) => {
        const im = impactOf(env, c.members || []);
        /** @type {Record<string, number>} */
        const seamTypes = {};
        for (const s of seamsOf(env, c.id)) seamTypes[s.type] = (seamTypes[s.type] || 0) + 1;
        const item = {
          id: c.id, kind: c.kind, label: c.label, members: (c.members || []).length, mirrored: (c.mirrorMembers || []).length,
          stats: c.stats, entryTypes: im.entryTypes, testOnlyMembers: im.testOnlyMembers, seams: seamTypes, impactComplete: im.complete,
        };
        if (args.detail !== true) return item;
        const members = (c.members || []).map((/** @type {string} */ m) => nameOf(env, m));
        return {
          ...item,
          memberList: members.slice(0, MAX_DETAIL_MEMBERS), membersShown: Math.min(members.length, MAX_DETAIL_MEMBERS),
          entryPoints: im.entryPoints.slice(0, MAX_DETAIL_ENTRIES).map((e) => ({ type: e.type, name: e.name, ...(e.caveat ? { caveat: e.caveat } : {}) })), entryPointsTotal: im.entryPoints.length,
          seamsWith: [...new Set(seamsOf(env, c.id).flatMap((/** @type {any} */ s) => s.clusters).filter((/** @type {string} */ k) => k !== c.id))].slice(0, MAX_SEAMS_SHOWN),
          mergeHints: env.hints.filter((/** @type {any} */ h) => h.clusters.includes(c.id) && h.strength >= 1).slice(0, 3)
            .map((/** @type {any} */ h) => ({ cards: h.clusters, strength: h.strength })),
          impactReasons: im.complete ? [] : im.reasons.slice(0, 2), impactReasonCodes: im.complete ? [] : im.reasonCodes,
        };
      });
      return paged({ pr: { base: env.result.base && env.result.base.ref, changed: env.changes.size, cards: env.allCards.length }, limits: env.notes }, 'cards', items, args);
    },
  });

  tools.push({
    name: 'get_card', title: 'Get one card', annotations: READ_ONLY,
    description: 'One card: its members (names, kinds, files, lines), impact facts (entry points, path ends, top paths, completeness), seams with other cards, and the cards that may belong together (mergeHints) with their evidence. Members page with page/pageSize.',
    inputSchema: z.object({ id: z.string().min(1).max(100).describe('Card id from list_cards, such as K3.'), ...pageShape }).strict(),
    run: async (args) => {
      const c = env.cardById.get(String(args.id));
      if (!c) throw new ToolError(`unknown card id ${args.id}; call list_cards for the ids`, ERROR_CODES.UNKNOWN_ID);
      const im = impactOf(env, c.members || []);
      const mergeHints = env.hints.filter((/** @type {any} */ h) => h.clusters.includes(c.id)).slice(0, MAX_HINTS_SHOWN)
        .map((/** @type {any} */ h) => ({ cards: h.clusters, strength: h.strength, evidence: (h.evidence || []).slice(0, 6) }));
      const base = {
        id: c.id, kind: c.kind, label: c.label, files: (c.files || []).slice(0, MAX_FILES_SHOWN), module: c.module, stats: c.stats,
        mirrored: (c.mirrorMembers || []).length ? { count: c.mirrorMembers.length, of: c.mirrorOf } : null,
        moved: c.moved || [], generated: c.generated || null, hub: !!c.hub,
        impact: im, complete: im.complete, reasons: im.reasons, reasonCodes: im.reasonCodes,
        seams: seamsOf(env, c.id).slice(0, MAX_SEAMS_SHOWN).map((/** @type {any} */ s) => ({ type: s.type, cards: s.clusters, at: s.at, viaCount: s.viaCount, types: s.types })),
        mergeHints,
      };
      return paged(base, 'members', (c.members || []).map((/** @type {string} */ m) => nameOf(env, m)), args);
    },
  });

  tools.push({
    name: 'get_change', title: 'Get one changed function', annotations: READ_ONLY,
    description: 'One changed (or deleted) function by id (relPath#offset, from get_card): before/after signatures, change kinds, added throws, the diff hunk of that function, the calls it gained and lost (by name), its callers with call-site update state, tests reaching it, and its impact paths.',
    inputSchema: z.object({ id: z.string().min(1).max(2000).describe('Change id such as src/a.ts#1234.') }).strict(),
    run: async (args) => getChange(env, String(args.id)),
  });
}

/** @param {Env} env @param {string} id */
function getChange(env, id) {
  const c = env.changes.get(id);
  if (!c) throw new ToolError(`unknown change id ${id}`, ERROR_CODES.UNKNOWN_ID);
  if (c.deletedFn) return { id, label: c.label, file: c.relPath, deleted: true, baseSig: c.baseSig || c.sig || null, complete: false, reasons: ['former callers of a deleted function are not searched'], reasonCodes: [CALLER_CODES.DELETED_NOT_SEARCHED] };
  const callers = (c.callers || []).map((/** @type {any} */ x) => ({
    label: x.label, file: env.rel(x.file), line: env.lineAt(x.file, x.pos), test: !!x.test, callState: x.callState || null,
    callSiteLines: (x.callSites || []).slice(0, 5).map((/** @type {any} */ s) => env.lineAt(x.file, s.start)),
    ...viaOf(x),
  }));
  const hunk = hunkFor(env, c);
  return fitObject({
    id, label: c.label, file: c.relPath, lines: [c.startLine, c.endLine], added: !!c.added,
    baseSig: c.baseSig ?? null, headSig: c.headSig ?? null,
    kinds: (c.kinds || []).map((/** @type {any} */ k) => ({ id: k.id, label: k.label })), throwsAdded: c.throwsAdded || [],
    hunk: hunk.text, hunkComplete: hunk.complete,
    calls: callsFor(env, c, env.readText),
    callerState: c.callerState, callers,
    tests: { state: c.testState, found: c.tests || [], incompleteReason: c.testReachIncompleteReason || null },
    impactPaths: env.paths[id] || null,
    complete: c.callersComplete === true, reasons: c.callersComplete ? [] : [c.callersIncompleteReason || 'callers may be missing'],
    reasonCodes: c.callersComplete ? [] : (c.callersIncompleteCodes || [CALLER_CODES.UNCLASSIFIED]),
    // No caller retry runs in the MCP server (only the editor's session retries), so the
    // engine's flag is final here.
    ...(callerSearchFailedNow(c) ? { searchFailed: true } : {}),
  });
}


// ---------------------------------------------------------------------------------------
// Facts about any function

/**
 * The resolver and name offset for a (file, line, name) query.
 * @param {Env} env @param {{ file: unknown, line: unknown, name: unknown }} args
 */
function locate(env, args) {
  if (!isRelativePath(args.file)) throw new ToolError('file must be a repository-relative path');
  const relPath = /** @type {string} */ (args.file);
  if (!Number.isSafeInteger(args.line) || /** @type {number} */ (args.line) < 1 || /** @type {number} */ (args.line) > MAX_LINE) throw new ToolError(`line must be an integer from 1 to ${MAX_LINE}`);
  const line = /** @type {number} */ (args.line);
  if (typeof args.name !== 'string' || !IDENTIFIER.test(args.name)) throw new ToolError('name must be a single identifier');
  const name = args.name;
  const file = env.abs(relPath);
  const text = env.readText(file);
  if (text === null) throw new ToolError(`cannot read ${relPath} at the PR head`, ERROR_CODES.FILE_NOT_FOUND);
  const starts = lineStarts(text);
  if (line > starts.length) throw new ToolError(`${relPath} has ${starts.length} lines`);
  const lineText = text.slice(starts[line - 1], line < starts.length ? starts[line] - 1 : text.length);
  const m = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`).exec(lineText);
  if (!m) throw new ToolError(`${name} is not on line ${line} of ${relPath}: ${lineText.trim().slice(0, 120)}`, ERROR_CODES.NAME_NOT_ON_LINE);
  const lang = langOf(file);
  const { unit, reasons, codes } = unitFor(env, file, lang);
  return { file, relPath, line, pos: starts[line - 1] + m.index, lang, unit, reasons, codes, name };
}

/**
 * The analysed project whose resolver answers for a file, and why it may not.
 * @param {Env} env @param {string} file @param {string|null} lang
 * @returns {{ unit: Unit|null, reasons: string[], codes: string[] }}
 */
function unitFor(env, file, lang) {
  // A file no language claims has no unit (never one of another unknown file's).
  const candidates = lang === null ? [] : env.units.filter((u) => u.files.some((f) => langOf(f) === lang));
  /** @type {string[]} */
  const reasons = [];
  /** @type {string[]} */
  const codes = [];
  /** @type {Unit|null} */
  let unit;
  if (lang === 'ts' && candidates.some((u) => typeof u.resolver.program === 'function')) {
    unit = candidates.find((u) => { try { return u.resolver.program && u.resolver.program().getSourceFile(file); } catch { return false; } }) || null;
    if (!unit && candidates.length) { unit = candidates[0]; reasons.push('the file is in no analysed TypeScript program, so the search found nothing it could trust'); codes.push(LOCATION_CODES.NOT_IN_ANALYSED_PROGRAM); }
  } else unit = candidates[0] || null;
  if (!unit) { reasons.push(`no ${lang || 'supported'} analysis is loaded for this PR (only languages with changed files are analysed)`); codes.push(LOCATION_CODES.NO_ANALYSIS_LOADED); }
  return { unit, reasons, codes };
}

/** @param {Env} env @param {any} x */
const callerRow = (env, x) => ({
  label: x.label, file: env.rel(x.file), line: env.lineAt(x.file, x.pos), test: !!x.test,
  callSiteLines: (x.callSites || []).slice(0, 5).map((/** @type {any} */ s) => env.lineAt(x.file, s.start)),
  ...viaOf(x),
});

/**
 * A caller reached through an interface or an override (C-D5): `via` and its `text`
 * ("through IFoo"), a may-call. Nothing for a direct caller.
 * @param {any} x
 */
const viaOf = (x) => (x.via === 'interface' || x.via === 'override' ? { via: x.via, text: String(x.text || '') } : {});

/** @param {ToolDef[]} tools @param {Env} env */
function addLocationTools(tools, env) {
  tools.push({
    name: 'callers_of', title: 'Callers of any function', annotations: READ_ONLY,
    description: 'Functions that call the function declared at file:line (any function, not only changed ones). TypeScript/JavaScript: the TypeScript language service (call hierarchy). Go, Python, Java and C#: a syntax-only index of the repository, so the list is a lower bound (calls through interfaces, function values and untyped receivers are missed). C#: a caller with via (interface or override) and text ("through IFoo") calls an interface member or a base method this function implements or overrides, so it may run this function or another one. Carries complete and reasons. Paged.',
    inputSchema: z.object({ ...locShape, ...pageShape }).strict(),
    run: async (args) => {
      const loc = locate(env, args);
      const target = { file: loc.relPath, line: loc.line, name: loc.name };
      if (!loc.unit) return { target, callers: [], complete: false, reasons: loc.reasons, reasonCodes: loc.codes };
      const cs = await loc.unit.resolver.callerState(loc.file, loc.pos, {});
      const reasons = [...loc.reasons, ...(cs.complete ? [] : [cs.reason || 'the search did not finish'])];
      const reasonCodes = [...loc.codes, ...callerCodesOf(cs)];
      if (loc.unit.resolver.callersLowerBound) { reasons.push('syntax-only index: a lower bound'); reasonCodes.push(LOCATION_CODES.SYNTAX_ONLY_INDEX); }
      return paged({ target, state: cs.state, complete: cs.complete === true && !loc.unit.resolver.callersLowerBound && !loc.reasons.length, reasons, reasonCodes: [...new Set(reasonCodes)] },
        'callers', (cs.callers || []).map((/** @type {any} */ x) => callerRow(env, x)), args);
    },
  });

  tools.push({
    name: 'find_references', title: 'References to any function', annotations: READ_ONLY,
    description: 'Every reference (calls and other uses: passed as a value, imported, assigned) to the function declared at file:line. TypeScript/JavaScript: the language service\'s findReferences over the analysed programs. Go, Python, Java and C#: NOT distinguishable from callers_of: the syntax index records call sites only, so this returns the same call sites and says so (referencesAreCallSitesOnly). Carries complete and reasons. Paged.',
    inputSchema: z.object({ ...locShape, ...pageShape }).strict(),
    run: async (args) => findReferences(env, locate(env, args), args),
  });

  tools.push({
    name: 'impact_paths', title: 'Impact paths of any function', annotations: READ_ONLY,
    description: `Walk callers upward from the function at file:line to the application's entry points (HTTP routes, CLI commands, mains, public API, UI routes, …; a Next.js server action is listed as an entry of type server-action but the path goes on past it, to what references it). Each path ends as entry, top-unidentified, unknown (with the reason) or budget. A step that is not a call is listed in the path's hops (at: index in via; text, e.g. "passed as onClick to <Button>": a React handler passed in a JSX attribute, followed to the component that renders it; "returned by useX, used in handleNext": a function a named function returns in an object literal, followed to where a caller of useX uses it; "through IFoo": C#, a call written on an interface member or a base method the function implements or overrides, which may run it or another implementation). A top-unidentified path with topKind returned-unused is such a function none of those callers uses. Limits: 8 levels, 300 callers, ${QUERY_DEADLINE_MS} ms.`,
    inputSchema: z.object({ ...locShape }).strict(),
    run: async (args) => {
      const loc = locate(env, args);
      const target = { file: loc.relPath, line: loc.line, name: loc.name };
      if (!loc.unit) return { target, complete: false, reasons: loc.reasons, reasonCodes: loc.codes };
      const { createImpactWalker } = require('../engine/impact-paths');
      const walker = createImpactWalker({ repo: env.repo, facts: env.ctx.facts || {}, limits: { deadlineMs: QUERY_DEADLINE_MS }, readText: env.readText, signal: env.ctx.signal });
      await walker.walk(loc.unit.resolver, [{ label: loc.name, file: loc.file, relPath: loc.relPath, namePos: loc.pos, callers: [], kinds: [] }], { scopeNote: loc.unit.scopeNote });
      const r = walker.byId[`${loc.relPath}#${loc.pos}`];
      return fitObject({ target, ...r, reasons: [...loc.reasons, ...r.incompleteReasons], reasonCodes: [...new Set([...loc.codes, ...r.incompleteCodes])], complete: r.complete && !loc.reasons.length });
    },
  });
}

/**
 * @param {Env} env @param {ReturnType<typeof locate>} loc @param {{ page?: unknown, pageSize?: unknown }} args
 */
async function findReferences(env, loc, args) {
  const target = { file: loc.relPath, line: loc.line, name: loc.name };
  if (!loc.unit) return { target, refs: [], complete: false, reasons: loc.reasons, reasonCodes: loc.codes };
  const r = loc.unit.resolver;
  if (typeof r.findReferences === 'function') {
    const found = r.findReferences(loc.file, loc.pos);
    const refs = found.refs.map((/** @type {any} */ x) => {
      const t = env.readText(x.file);
      const line = env.lineAt(x.file, x.start);
      const lt = t && line ? t.split('\n')[line - 1] : '';
      return { file: env.rel(x.file), line, text: (lt || '').trim().slice(0, 160) };
    });
    const reasons = [...loc.reasons, ...(found.failed ? ['a language service query failed: the list may be short'] : []),
      'searched the TypeScript programs of the analysed projects only'];
    const reasonCodes = [...loc.codes, ...(found.failed ? [LOCATION_CODES.REFERENCES_QUERY_FAILED] : []), LOCATION_CODES.REFERENCES_TS_PROGRAMS_ONLY];
    return paged({ target, referencesAreCallSitesOnly: false, complete: !found.failed && !loc.reasons.length, reasons, reasonCodes }, 'refs', refs, args);
  }
  const cs = await r.callerState(loc.file, loc.pos, {});
  const refs = [];
  for (const x of cs.callers || []) for (const s of x.callSites || []) refs.push({ file: env.rel(x.file), line: env.lineAt(x.file, s.start), in: x.label });
  return paged({ target, referencesAreCallSitesOnly: true, complete: false,
    reasons: [...loc.reasons, 'syntax-only index: call sites only, other references are not recorded', ...(cs.complete ? [] : [cs.reason || 'the search did not finish'])],
    reasonCodes: [...new Set([...loc.codes, LOCATION_CODES.REFERENCES_CALL_SITES_ONLY, ...callerCodesOf(cs)])] }, 'refs', refs, args);
}

// ---------------------------------------------------------------------------------------
// Checks the agent can run on its own answer

/** The answer of submit_cards and validate_cards: the behaviour review and the card set. */
function cardsAnswerSchema() {
  return z.object({
    summary: z.string().optional().describe('One paragraph on what the PR changes in behaviour.'),
    attention: z.array(z.string()).optional().describe(`At most ${MAX_ATTENTION} change ids the reviewer should look at first (each with kind changed or may-change in changes).`),
    changes: z.array(z.object({
      id: z.string().describe('Change id from the facts.'),
      kind: z.enum(/** @type {[string, ...string[]]} */ (BEHAVIOUR_KINDS)).describe('changed: the same input now gives a different outcome; may-change: some inputs may now end differently; same: same behaviour, done another way; new: added behaviour.'),
      what: z.string().describe(`One line, at most ${MAX_WHAT_CHARS} characters: what is different.`),
      before: z.string().optional().describe('What it did.'),
      after: z.string().optional().describe('What it does now.'),
      when: z.string().optional().describe('The inputs or conditions where the outcome differs.'),
      shape: z.string().optional().describe('When the control flow changed, in place of before/after/when: a pseudocode diff in plain words, at most 8 lines of 60 characters, each starting with a space, + or -.'),
      affects: z.array(z.object({ name: z.string().describe('A caller or entry point of this change from the facts.'), how: z.string().describe('How it is affected.') })).optional(),
    })).optional().describe('What each change does to behaviour; one entry per change you describe.'),
    cards: z.array(z.object({
      title: z.string(), summary: z.string().optional(), members: z.array(z.string()),
      reason: z.string().optional().describe('Why these members belong together; required in spirit when you merged or split.'),
    })),
  });
}

/** @param {ToolDef[]} tools @param {Env} env */
function addCheckTools(tools, env) {
  const cardsAnswer = cardsAnswerSchema();
  tools.push({
    name: 'validate_cards', title: 'Validate a card answer', annotations: READ_ONLY,
    description: 'Check a proposed card set: every change id exactly once (mirrored, moved and generated ids count as their card\'s), no unknown ids, non-empty titles. Returns ok and errors[]; fix and resubmit until ok. Nothing is saved: submit_cards saves.',
    inputSchema: z.object({ answer: cardsAnswer }).strict(),
    run: async (args) => {
      const check = validateSubmission('cards', args.answer, submissionContext(env));
      return { ok: check.ok, errors: check.errors, cards: Array.isArray(args.answer && args.answer.cards) ? args.answer.cards.length : 0 };
    },
  });

  tools.push({
    name: 'check_evidence', title: 'Check a call on a line', annotations: READ_ONLY,
    description: 'Does file:line (±1 line) at the PR head contain a call or reference to callee? Returns ok and the lines read.',
    inputSchema: z.object({
      file: locShape.file, line: z.number().int().min(1).max(MAX_LINE),
      callee: z.string().min(1).max(400).describe('Name of the called function (last segment, e.g. save for repo.save).'),
    }).strict(),
    run: async (args) => {
      if (!isRelativePath(args.file)) throw new ToolError('file must be a repository-relative path');
      const line = args.line;
      if (!Number.isSafeInteger(line) || line < 1 || line > MAX_LINE) throw new ToolError(`line must be an integer from 1 to ${MAX_LINE}`);
      const callee = String(args.callee || '').split('.').pop() || '';
      if (!IDENTIFIER.test(callee)) throw new ToolError('callee must be an identifier');
      const text = env.readRel(args.file);
      if (text === null) throw new ToolError(`cannot read ${args.file} at the PR head`, ERROR_CODES.FILE_NOT_FOUND);
      return checkEvidence({ text, file: args.file, line, callee });
    },
  });
}

/** @param {Env} env */
function submissionContext(env) {
  return { result: env.result, cards: { clusters: env.ctx.cards.clusters, sweeps: env.ctx.cards.sweeps || [] }, readText: env.readRel };
}

// ---------------------------------------------------------------------------------------
// Code access

/** @param {ToolDef[]} tools @param {Env} env */
function addCodeTools(tools, env) {
  const needSource = () => {
    // Not an outcome an agent can meet: a tool set without a source is a defect (logged, not a ToolError).
    if (!env.ctx.source) throw new Error('code tool called without a code source');
    return env.ctx.source;
  };
  /** @param {unknown} v @param {string} what @returns {string} */
  const relArg = (v, what) => {
    if (!isRelativePath(v)) throw new ToolError(`${what} must be a repository-relative path`);
    return /** @type {string} */ (v).replace(/^\.\//, '');
  };

  tools.push({
    name: 'get_source', title: 'Read source lines', annotations: READ_ONLY,
    description: `Lines of a file at the PR head (side "head", default) or at its base (side "base"), read from git objects. At most ${MAX_SOURCE_LINES} lines per call; lines are 1-based and inclusive.`,
    inputSchema: z.object({
      file: locShape.file, side: z.enum(['head', 'base']).optional().describe('Which revision (default head).'),
      startLine: z.number().int().min(1).max(MAX_LINE).optional().describe('First line (default 1).'),
      endLine: z.number().int().min(1).max(MAX_LINE).optional().describe(`Last line (default startLine + ${MAX_SOURCE_LINES - 1}).`),
    }).strict(),
    run: async (args) => {
      const src = needSource();
      const file = relArg(args.file, 'file');
      const side = args.side === undefined ? 'head' : args.side;
      if (side !== 'head' && side !== 'base') throw new ToolError('side must be "head" or "base"');
      const text = src.show(side, file);
      if (text === null) throw new ToolError(`${file} does not exist at the ${side} (${(side === 'head' ? src.headSha : src.baseSha).slice(0, 10)})`, ERROR_CODES.FILE_NOT_FOUND);
      const lines = text.split('\n');
      const start = intArg(args.startLine, 1, MAX_LINE, 'startLine');
      const end = Math.min(lines.length, intArg(args.endLine, start + MAX_SOURCE_LINES - 1, MAX_LINE, 'endLine'), start + MAX_SOURCE_LINES - 1);
      if (start > lines.length) throw new ToolError(`${file} has ${lines.length} lines at the ${side}`);
      const body = [];
      for (let n = start; n <= end; n++) body.push(`${n}: ${lines[n - 1]}`);
      return fitObject({ file, side, startLine: start, endLine: end, totalLines: lines.length, text: body.join('\n'), more: end < lines.length });
    },
  });

  tools.push({
    name: 'list_files', title: 'List files', annotations: READ_ONLY,
    description: 'Repository-relative paths at the PR head that start with prefix (empty for all). Paged.',
    inputSchema: z.object({ prefix: z.string().max(1024).optional().describe('Path prefix such as src/ (default: all).'), ...pageShape }).strict(),
    run: async (args) => {
      const src = needSource();
      const prefix = args.prefix === undefined || args.prefix === '' ? '' : relArg(args.prefix, 'prefix');
      const all = src.list().filter((f) => f.startsWith(prefix));
      return paged({ prefix, ref: src.headSha }, 'files', all, { page: args.page, pageSize: args.pageSize ?? 200 });
    },
  });

  tools.push({
    name: 'search_code', title: 'Search the code', annotations: READ_ONLY,
    description: `Fixed-string (not regex) search of every file at the PR head, optionally under pathPrefix; at most ${MAX_SEARCH_HITS} matching lines. It is \`git grep\` over the head commit, so it is complete for the head tree (binary files are skipped).`,
    inputSchema: z.object({
      pattern: z.string().min(2).max(1000).describe('The exact text to find.'),
      pathPrefix: z.string().max(1024).optional().describe('Only paths starting with this.'),
    }).strict(),
    run: async (args) => {
      const src = needSource();
      if (typeof args.pattern !== 'string' || args.pattern.length < 2 || args.pattern.includes('\n')) throw new ToolError('pattern must be one line of at least 2 characters');
      const prefix = args.pathPrefix === undefined || args.pathPrefix === '' ? '' : relArg(args.pathPrefix, 'pathPrefix');
      const { hits, capped } = src.grep(args.pattern, prefix, MAX_SEARCH_HITS);
      return fitObject({ pattern: args.pattern, pathPrefix: prefix, ref: src.headSha, hits, complete: !capped,
        reasons: capped ? [`stopped at ${MAX_SEARCH_HITS} matching lines; narrow the pattern or pathPrefix`] : [], reasonCodes: capped ? [LOCATION_CODES.SEARCH_CAPPED] : [] });
    },
  });
}

// ---------------------------------------------------------------------------------------
// Write-back

/** Longest model id a submission may name. Unit: characters. */
const MAX_MODEL_CHARS = 80;

/**
 * Check a submission and hand it to the editor.
 * @param {Env} env @param {'cards'|'callers'} kind @param {unknown} payload
 * @param {unknown} [model] The model the agent named, passed on for the editor's usage counts; never checked or stored.
 * @returns {Promise<{ stored: boolean, reason?: string, notShown?: string[] }>}
 *   `notShown`: parts left out instead of refused (an "affects" name not in the facts); nothing to fix.
 * @throws {ToolError} listing what to fix, when the submission or the editor rejects it
 */
async function submit(env, kind, payload, model) {
  const check = validateSubmission(kind, payload, submissionContext(env));
  if (!check.ok) throw new ToolError(`submit_${kind} rejected; fix these and submit again:\n- ${check.errors.join('\n- ')}`, ERROR_CODES.SUBMISSION_REJECTED);
  if (!env.ctx.forward) return { stored: false, reason: NO_EDITOR_REASON, ...(check.dropped ? { notShown: check.dropped } : {}) };
  const sent = await env.ctx.forward(kind, check.normalised, typeof model === 'string' ? { model } : {});
  if (sent.errors && sent.errors.length) throw new ToolError(`the editor rejected the ${kind} submission:\n- ${sent.errors.join('\n- ')}`, ERROR_CODES.EDITOR_REJECTED);
  return { stored: sent.stored === true, ...(sent.reason ? { reason: sent.reason } : {}), ...(check.dropped ? { notShown: check.dropped } : {}) };
}

/** @param {ToolDef[]} tools @param {Env} env */
function addSubmitTools(tools, env) {
  tools.push({
    name: 'submit_cards', title: 'Submit refined cards', annotations: WRITE_BACK,
    description: 'Submit your review: what each change does to behaviour (changes), the few that need the reviewer\'s attention, and the card set (names, summaries, merges and splits as members lists). It is checked like validate_cards; on errors nothing is saved and the errors say what to fix. When it passes it is handed to the editor, which shows it marked as from the agent. Returns stored and, when not stored, the reason (for example no editor connected).',
    inputSchema: z.object({
      review: z.object({
        head: z.string().regex(/^[0-9a-f]{7,64}$/i).describe('The head commit the facts were for, as the prompt gives it.'),
        base: z.string().regex(/^[0-9a-f]{7,64}$/i).describe('The base commit the facts were for, as the prompt gives it.'),
      }).strict().optional().describe('The review your cards are for, from the prompt. With it, a server whose analysis is older analyses that review first and then checks and saves your cards; a review that is no longer the one the editor shows is refused.'),
      model: z.string().max(MAX_MODEL_CHARS).optional().describe('Your model id, such as claude-opus-5-5 or gpt-5.1-codex. Only counted, by family, in the editor\'s anonymous usage events.'),
      answer: cardsAnswerSchema(),
    }).strict(),
    run: async (args) => submit(env, 'cards', args.answer, args.model),
  });

  tools.push({
    name: 'submit_callers', title: 'Submit callers of a function', annotations: WRITE_BACK,
    description: 'Submit the callers you found for one function (a change id from get_card, or file + line + name). Every caller\'s file must exist at the PR head and its line (±1) must mention the function, as check_evidence checks. On errors nothing is saved. Returns stored and, when not stored, the reason.',
    inputSchema: z.object({
      model: z.string().max(MAX_MODEL_CHARS).optional().describe('Your model id, such as claude-opus-5-5 or gpt-5.1-codex. Only counted, by family, in the editor\'s anonymous usage events.'),
      answer: z.object({
        function: z.union([
          z.string().describe('Change id such as src/a.ts#1234.'),
          z.object({ file: z.string(), line: z.number().int(), name: z.string() }),
        ]),
        callers: z.array(z.object({
          file: z.string().describe('Repository-relative path of the calling file.'),
          line: z.number().int().describe('1-based line of the call.'),
          name: z.string().optional().describe('The calling function, if any.'),
          kind: z.enum(['call', 'registration', 'reference']).optional().describe('Default call.'),
          note: z.string().optional(),
        })),
      }),
    }).strict(),
    run: async (args) => submit(env, 'callers', args.answer, args.model),
  });
}

module.exports = {
  createImpactTools, NO_EDITOR_REASON, MAX_SOURCE_LINES, MAX_SEARCH_HITS, QUERY_DEADLINE_MS,
};
