// @ts-check
'use strict';
/**
 * C# verification harness (Part C). A development script, not part of `npm test`.
 *
 *   node test/lsp-harness/csharp-verify.js --syntactic --repo <C# clone> --commit <sha>
 *        --outline <module exporting outlineOf(text, path)> [--prs <n,n,…>] [--tools <dir>]
 *   node test/lsp-harness/csharp-verify.js --syntactic --callers [--preview | --both] --repo <C# clone> --commit <sha> [--oracle <semantic json>]
 *   node test/lsp-harness/csharp-verify.js --oracle-only --repo <C# clone> --commit <sha>
 *   node test/lsp-harness/csharp-verify.js --signatures [--all-kinds] --repo <C# clone> --commit <sha>
 *   node test/lsp-harness/csharp-verify.js --kinds --repo <C# clone> --commit <sha> --prs <n,n,…>
 *   node test/lsp-harness/csharp-verify.js --fixture-keys [--write]
 *   node test/lsp-harness/csharp-verify.js --prepare [--fetch] --repo <dedicated C# clone> [--prs <n,n,…>] [--corpus <json>]
 *   node test/lsp-harness/csharp-verify.js --editor --repo <dedicated C# clone> [--prs <n,n,…>] [--corpus <json>]
 *
 * `--prepare` and `--editor` (C7): see "C7" below.
 *
 * `--fixture-keys`: pins the oracle's key function on constructs the test repositories lack
 * (extension blocks, checked operators and conversions, indexers, generic explicit
 * implementations). Each `test/csharp-syntax-oracle/fixtures/<name>.cs` is committed into a
 * throwaway git repository in the OS temp folder and run through the oracle (seconds, no
 * cache); its members' `<kind> <key>` lines must equal `<name>.expected.json`. `--write`
 * rewrites the expected files from the oracle (review the diff by hand).
 *
 * `--signatures` (C2): src/languages/csharp/signature.js on every method and constructor's
 * text (the oracle's span; `--all-kinds` adds properties, indexers, operators, conversions),
 * every field compared with the oracle's (name, explicit interface, modifiers, attributes,
 * type parameters, return type, each parameter's name, type, modifiers, default, attributes
 * and key type, the key's parameter text, header, body kind). Exit 0 only at 100% agreement.
 * `--kinds` (C2): the PRs' members whose header changed (oracle headers, J-D3 pairing), each
 * with `csharpKindsOf`, for checking by hand.
 *
 * `--syntactic --callers [--preview]` (C8a): the syntax index's callers against the semantic
 * oracle (C0a-2); see "the caller check" below. Exit 0 when direct precision >= 95%, no miss
 * sits on an answer marked complete and (`--preview`) no answer is complete.
 *
 * `--syntactic` (C0a-1): a candidate text outline against the Roslyn syntax oracle
 * (test/csharp-syntax-oracle/, README.md there for its format), which shares no code with
 * src/. Nothing of the repository is checked out, built or run: files are read from git
 * objects at the commit.
 *
 * The candidate: `require(<--outline>).outlineOf(text, path)` returns the file's members as
 * `{ key, kind?, nameOffset?, start, end }[]`, offsets in UTF-16 code units with the oracle's
 * meaning (Roslyn `Span`: attributes in, leading trivia and XML doc comments out) and keys per
 * C-D6 (repeats `#2` in source order); it throws for a file it cannot read. C3's outline:
 * `--outline test/lsp-harness/csharp-outline-adapter.js`.
 *
 * 1. Whole repository at --commit: each candidate member is paired with one oracle member of
 *    its file (the same key; else the same `nameOffset` when the candidate gives it; else the
 *    largest span overlap).
 *    Precision = paired / candidate members; recall = paired / oracle members; ranges = paired
 *    with start and end equal (and, separately, start and end lines equal); keys = paired with
 *    equal keys. Per kind for the oracle's members.
 * 2. `--prs`: for each PR (a merge commit "Merge pull request #N" or a squash commit "(#N)"
 *    reachable from --commit; base = its first parent), the changed members of its changed
 *    non-test .cs files, as java-verify.js computes them: rows `<path>#<key>|added|changed|removed`,
 *    J-D3 pairing (one gone and one new key of a name in a file: the new takes the old key),
 *    changed = a head member whose lines hold an added line of `git diff -U0` or a pure
 *    deletion between two of its lines. The same rule runs over the candidate's members and
 *    the oracle's; precision and recall of the candidate's rows.
 *
 * Cache: <tools>/cache/
 *   syntax-<repo>-<sha12>-<toolhash>.json (whole commit) and
 *   prs-<repo>-<listhash>-<toolhash>.json (PR files), toolhash = sha256 of the oracle's
 *   Program.cs + SyntaxOracle.csproj (which pins the Roslyn version). The oracle is built
 *   into <tools>/oracle-syntax/ (default the scratchpad's csharp-tools/, scratchpad.js) with
 *   the SDK there (<tools>/env.sh's variables), rebuilt when the toolhash changes.
 *
 * Exit code: 0 when members are 100% precise with recall >= 99%, ranges and keys all equal and
 * PR rows (if any) 100% precise with recall >= 98%; 1 otherwise; 2 on a usage error.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { scratchpadPath } = require('./scratchpad');

const ORACLE_SRC = path.join(__dirname, '..', 'csharp-syntax-oracle');
const ORACLE_FILES = ['Program.cs', 'SyntaxOracle.csproj'];
const ORACLE_DEADLINE_MS = 600000;
const MAX_LISTED = 15;

/** @param {string} repo @param {...string} args */
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 30 });
/** Test paths (C1 will own the real rule): a tests/ folder, a *Tests/ project, a *Tests.cs file. @param {string} p */
const isTestPath = (p) => /(^|\/)tests?\//i.test(p) || /Tests?(\.\w+)?\//.test(p) || /Tests?\.cs$/.test(p);
const isCs = (/** @type {string} */ p) => /\.cs$/.test(p) && !p.split('/').slice(0, -1).some((s) => s === 'bin' || s === 'obj');

// ---- the oracle ------------------------------------------------------------------------

function toolHash() {
  const h = crypto.createHash('sha256');
  for (const f of ORACLE_FILES) h.update(fs.readFileSync(path.join(ORACLE_SRC, f)));
  return h.digest('hex').slice(0, 12);
}

/** @param {string} tools */
function dotnetEnv(tools) {
  const root = path.join(tools, 'dotnet');
  return {
    ...process.env, DOTNET_ROOT: root, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
    DOTNET_CLI_HOME: path.join(tools, 'dotnet-home'), NUGET_PACKAGES: path.join(tools, 'nuget'), PATH: `${root}:${process.env.PATH}`,
  };
}

/** The built oracle (rebuilt when its source changed). @param {string} tools @param {string} hash */
function ensureOracle(tools, hash) {
  const dir = path.join(tools, 'oracle-syntax');
  const dll = path.join(dir, 'out', 'SyntaxOracle.dll');
  const stamp = path.join(dir, 'out', '.toolhash');
  if (fs.existsSync(dll) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === hash) return dll;
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ORACLE_FILES) fs.copyFileSync(path.join(ORACLE_SRC, f), path.join(dir, f));
  const t0 = Date.now();
  execFileSync(path.join(tools, 'dotnet', 'dotnet'), ['build', path.join(dir, 'SyntaxOracle.csproj'), '-c', 'Release', '-o', path.join(dir, 'out'), '-nologo', '-v', 'q'],
    { cwd: dir, env: dotnetEnv(tools), stdio: ['ignore', 'pipe', 'inherit'], timeout: ORACLE_DEADLINE_MS });
  fs.writeFileSync(stamp, hash);
  console.log(`oracle built in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return dll;
}

/**
 * The oracle's answer, cached. `what` is a commit, or `{ list }` (`<commit>:<path>` lines).
 * @param {{ repo: string, tools: string, what: string | { list: string[] }, name?: string }} o the cache file's repository name (default the folder's)
 * @returns {{ files: any[], cached: boolean, ms: number }}
 */
function oracle({ repo, tools, what, name = path.basename(path.resolve(repo)) }) {
  const hash = toolHash();
  const cacheDir = path.join(tools, 'cache');
  let file;
  if (typeof what === 'string') {
    file = path.join(cacheDir, `syntax-${name}-${git(repo, 'rev-parse', `${what}^{commit}`).trim().slice(0, 12)}-${hash}.json`);
  } else {
    const lh = crypto.createHash('sha256').update(what.list.join('\n')).digest('hex').slice(0, 12);
    file = path.join(cacheDir, `prs-${name}-${lh}-${hash}.json`);
  }
  const t0 = Date.now();
  if (fs.existsSync(file)) return { files: JSON.parse(fs.readFileSync(file, 'utf8')).files, cached: true, ms: Date.now() - t0 };
  const dll = ensureOracle(tools, hash);
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmp = `${file}.tmp`;
  const t1 = Date.now();
  let arg = /** @type {string} */ (what);
  if (typeof what !== 'string') { arg = `--list=${file}.list`; fs.writeFileSync(`${file}.list`, `${what.list.join('\n')}\n`); }
  execFileSync(path.join(tools, 'dotnet', 'dotnet'), [dll, path.resolve(repo), arg, tmp],
    { env: dotnetEnv(tools), stdio: ['ignore', 'inherit', 'inherit'], timeout: ORACLE_DEADLINE_MS });
  fs.renameSync(tmp, file);
  if (typeof what !== 'string') fs.rmSync(`${file}.list`);
  return { files: JSON.parse(fs.readFileSync(file, 'utf8')).files, cached: false, ms: Date.now() - t1 };
}

// ---- reading the repository --------------------------------------------------------------

/** Texts of `<commit>:<path>` objects through one `git cat-file --batch`. @param {string} repo @param {string[]} names */
function readObjects(repo, names) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!names.length) return out;
  const buf = execFileSync('git', ['-C', repo, 'cat-file', '--batch'], { input: `${names.join('\n')}\n`, maxBuffer: 1 << 30 });
  let at = 0;
  for (const name of names) {
    const nl = buf.indexOf(10, at);
    const header = buf.toString('utf8', at, nl);
    at = nl + 1;
    if (header.endsWith(' missing')) continue;
    const size = Number(header.split(' ')[2]);
    out.set(name, buf.toString('utf8', at, at + size));
    at += size + 1;
  }
  return out;
}

/** 1-based line of each offset. @param {string} text */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (/** @type {number} */ off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

/**
 * The candidate's members of a text, lines added. `outlineOf` is given the file's path too
 * (top-level statements are keyed by its basename).
 * @param {(t: string, file: string) => any[]} outlineOf @param {string} text @param {string} file
 */
function candidateOf(outlineOf, text, file) {
  const lineOf = lineIndex(text);
  return outlineOf(text, file).map((m) => ({ ...m, startLine: lineOf(m.start), endLine: lineOf(Math.max(m.start, m.end - 1)) }));
}

// ---- 1. whole commit ----------------------------------------------------------------------

/** One-to-one pairing of candidate and oracle members of a file. @param {any[]} ours @param {any[]} theirs */
function pairMembers(ours, theirs) {
  const used = new Set();
  /** @type {Map<any, any>} */
  const pairOf = new Map();
  // 1. the same key in the file; 2. the same name offset; 3. the largest span overlap.
  const byKey = new Map(theirs.map((o) => [o.key, o]));
  for (const c of ours) {
    const o = byKey.get(c.key);
    if (o && !used.has(o)) { used.add(o); pairOf.set(c, o); }
  }
  for (const c of ours) {
    if (pairOf.has(c)) continue;
    let best = null;
    let bestScore = 0;
    for (const o of theirs) {
      if (used.has(o)) continue;
      if (c.nameOffset !== undefined) { if (o.nameOffset === c.nameOffset) { best = o; break; } continue; }
      const overlap = Math.min(c.end, o.end) - Math.max(c.start, o.start);
      const score = overlap > 0 ? overlap / Math.max(c.end - c.start, o.end - o.start) : 0;
      if (score > bestScore) { best = o; bestScore = score; }
    }
    if (best) { used.add(best); pairOf.set(c, best); }
  }
  /** @type {[any, any][]} */
  const pairs = ours.filter((c) => pairOf.has(c)).map((c) => [c, pairOf.get(c)]);
  return { pairs, extra: ours.filter((c) => !pairOf.has(c)), missed: theirs.filter((o) => !used.has(o)) };
}

const pct = (/** @type {number} */ a, /** @type {number} */ b) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');

/** @param {string} repo @param {string} commit @param {(t: string, file: string) => any[]} outlineOf @param {string} tools */
function wholeCommit(repo, commit, outlineOf, tools) {
  const o = oracle({ repo, tools, what: commit });
  console.log(`oracle: ${o.files.length} files, ${o.cached ? 'cached' : 'computed'} in ${(o.ms / 1000).toFixed(1)} s`);
  const sha = git(repo, 'rev-parse', `${commit}^{commit}`).trim();
  const texts = readObjects(repo, o.files.map((f) => `${sha}:${f.path}`));
  const T = { ours: 0, oracle: 0, paired: 0, ranges: 0, lines: 0, keys: 0, diagnostics: 0, topLevel: 0, hasIf: 0 };
  /** @type {Record<string, { oracle: number, paired: number, ranges: number, keys: number }>} */
  const byKind = Object.create(null);
  /** @type {Record<string, string[]>} */
  const examples = { extra: [], missed: [], range: [], key: [], threw: [] };
  for (const f of o.files) {
    const text = /** @type {string} */ (texts.get(`${sha}:${f.path}`));
    if (f.diagnostics) T.diagnostics++;
    if (f.topLevelStatements) T.topLevel++;
    if (f.hasIf) T.hasIf++;
    let ours;
    try { ours = candidateOf(outlineOf, text, f.path); } catch (e) { examples.threw.push(`${f.path}: ${/** @type {Error} */ (e).message}`); ours = []; }
    const { pairs, extra, missed } = pairMembers(ours, f.members);
    T.ours += ours.length; T.oracle += f.members.length; T.paired += pairs.length;
    for (const m of f.members) (byKind[m.kind] ||= { oracle: 0, paired: 0, ranges: 0, keys: 0 }).oracle++;
    for (const [c, m] of pairs) {
      const k = byKind[m.kind];
      k.paired++;
      const rangeOk = c.start === m.start && c.end === m.end;
      if (rangeOk) { T.ranges++; k.ranges++; } else examples.range.push(`${f.path}:${m.startLine} ${m.key}: ours [${c.start}, ${c.end}) lines ${c.startLine}-${c.endLine}, Roslyn [${m.start}, ${m.end}) lines ${m.startLine}-${m.endLine}`);
      if (c.startLine === m.startLine && c.endLine === m.endLine) T.lines++;
      if (c.key === m.key) { T.keys++; k.keys++; } else examples.key.push(`${f.path}:${m.startLine} ours ${c.key} | Roslyn ${m.key}`);
    }
    for (const c of extra) examples.extra.push(`${f.path}:${c.startLine} ${c.key}`);
    for (const m of missed) examples.missed.push(`${f.path}:${m.startLine} ${m.kind} ${m.key}`);
  }
  console.log(`files: ${o.files.length} (parse errors in ${T.diagnostics}, top-level statements in ${T.topLevel}, #if in ${T.hasIf})`);
  console.log(`members: ours ${T.ours}, Roslyn ${T.oracle}, paired ${T.paired}: precision ${pct(T.paired, T.ours)}, recall ${pct(T.paired, T.oracle)}`);
  console.log(`of the paired: ranges equal ${T.ranges} (${pct(T.ranges, T.paired)}), lines equal ${T.lines} (${pct(T.lines, T.paired)}), keys equal ${T.keys} (${pct(T.keys, T.paired)})`);
  console.log('by Roslyn kind (members / paired / ranges equal / keys equal):');
  for (const [kind, k] of Object.entries(byKind).sort((a, b) => b[1].oracle - a[1].oracle)) console.log(`  ${kind.padEnd(20)} ${String(k.oracle).padStart(6)} ${String(k.paired).padStart(6)} ${String(k.ranges).padStart(6)} ${String(k.keys).padStart(6)}`);
  for (const [what, xs] of Object.entries(examples)) {
    if (!xs.length) continue;
    console.log(`${what}: ${xs.length}`);
    for (const x of xs.slice(0, MAX_LISTED)) console.log(`  ${x}`);
  }
  return T.ours === T.paired && T.paired >= 0.99 * T.oracle && T.ranges === T.paired && T.keys === T.paired && !examples.threw.length;
}

// ---- 2. changed members per PR -------------------------------------------------------------

/** PR number → `{ number, head, base }`, from merge or squash subjects reachable from `from`. @param {string} repo @param {string} from @param {number[]} numbers */
function resolvePrs(repo, from, numbers) {
  const log = git(repo, 'log', '--first-parent', '-n', '3000', '--format=%H%x09%P%x09%s', from).split('\n').filter(Boolean);
  return numbers.map((n) => {
    const line = log.find((l) => {
      const s = l.split('\t')[2];
      return s.startsWith(`Merge pull request #${n} `) || s.endsWith(`(#${n})`);
    });
    if (!line) throw new Error(`PR #${n}: no merge or squash commit reachable from ${from}`);
    const [head, parents] = line.split('\t');
    return { number: n, head, base: parents.split(' ')[0] };
  });
}

/** @param {string} repo @param {{ head: string, base: string }} pr */
function changedFiles(repo, pr) {
  return git(repo, 'diff', '--name-status', '-M', pr.base, pr.head).trim().split('\n').filter(Boolean).map((l) => {
    const [st, a, b] = l.split('\t');
    return { path: st[0] === 'R' ? b : a, oldPath: a, status: st[0] };
  }).filter((f) => isCs(f.path) && !isTestPath(f.path));
}

/** Head lines with an added line, and pure deletions. @param {string} repo @param {{ head: string, base: string }} pr @param {{ path: string, oldPath: string }} f */
function hunksOf(repo, pr, f) {
  const diff = git(repo, 'diff', '-U0', '-M', pr.base, pr.head, '--', ...(f.oldPath !== f.path ? [f.oldPath, f.path] : [f.path]));
  /** @type {number[]} */
  const added = [];
  /** @type {number[]} */
  const pureDeletions = [];
  for (const line of diff.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count === 0) pureDeletions.push(start);
    for (let l = start; l < start + count; l++) added.push(l);
  }
  return { added, pureDeletions };
}

/** J-D3 over keys: one gone and one new of a name pair up. @param {any[]} base @param {any[]} head */
function paired(base, head) {
  const bk = new Set(base.map((m) => m.key));
  const hk = new Set(head.map((m) => m.key));
  const nameOf = (/** @type {any} */ m) => m.key.replace(/#\d+$/, '').replace(/[([].*$/s, '');
  /** @type {Map<string, { gone: any[], fresh: any[] }>} */
  const groups = new Map();
  const g = (/** @type {string} */ n) => { if (!groups.has(n)) groups.set(n, { gone: [], fresh: [] }); return /** @type {{ gone: any[], fresh: any[] }} */ (groups.get(n)); };
  for (const b of base) if (!hk.has(b.key)) g(nameOf(b)).gone.push(b);
  for (const h of head) if (!bk.has(h.key)) g(nameOf(h)).fresh.push(h);
  const rename = new Map();
  for (const { gone, fresh } of groups.values()) if (gone.length === 1 && fresh.length === 1) rename.set(fresh[0], gone[0].key);
  // `headKey`: the key at the head, which the semantic oracle at the head binds calls to.
  return head.map((h) => (rename.has(h) ? { ...h, key: rename.get(h), headKey: h.key } : h));
}

/** Rows of one file from its two sides' members. @param {any} f @param {any[]} baseMembers @param {any[]} headMembers */
function rowsOf(f, baseMembers, headMembers) {
  const rows = [];
  const base = f.status === 'A' ? [] : baseMembers;
  const head = f.status === 'D' ? [] : paired(base, headMembers);
  const baseKeys = new Set(base.map((m) => m.key));
  const headKeys = new Set(head.map((m) => m.key));
  const baseByKey = new Map(base.map((m) => [m.key, m]));
  for (const b of base) if (!headKeys.has(b.key)) rows.push({ id: `${f.path}#${b.key}|removed`, line: `${f.oldPath}:${b.startLine} (base)`, kind: b.kind });
  for (const h of head) {
    if (!baseKeys.has(h.key)) { rows.push({ id: `${f.path}#${h.key}|added`, line: `${f.path}:${h.startLine}`, kind: h.kind }); continue; }
    const touched = f.hunks.added.some((/** @type {number} */ l) => h.startLine <= l && l <= h.endLine)
      || f.hunks.pureDeletions.some((/** @type {number} */ after) => h.startLine <= after && after + 1 <= h.endLine);
    // `header`: the oracle's header texts differ (oracle members only; a candidate gives none).
    const b = baseByKey.get(h.key);
    if (touched) rows.push({ id: `${f.path}#${h.key}|changed`, line: `${f.path}:${h.startLine}`, kind: h.kind, headKey: h.headKey || h.key, header: h.header !== undefined && b.header !== h.header ? `${b.header} → ${h.header}` : null });
  }
  return rows;
}

/** @param {string} repo @param {string} commit @param {number[]} numbers @param {(t: string, file: string) => any[]} outlineOf @param {string} tools */
function prMode(repo, commit, numbers, outlineOf, tools) {
  const prs = resolvePrs(repo, commit, numbers);
  const perPr = prs.map((pr) => ({ pr, files: changedFiles(repo, pr).map((f) => ({ ...f, hunks: hunksOf(repo, pr, f) })) }));
  /** @type {string[]} */
  const list = [];
  for (const { pr, files } of perPr) {
    for (const f of files) {
      if (f.status !== 'A') list.push(`${pr.base}:${f.oldPath}`);
      if (f.status !== 'D') list.push(`${pr.head}:${f.path}`);
    }
  }
  const unique = [...new Set(list)];
  const o = oracle({ repo, tools, what: { list: unique } });
  console.log(`PR oracle: ${o.files.length} file versions, ${o.cached ? 'cached' : 'computed'} in ${(o.ms / 1000).toFixed(1)} s`);
  const oracleBy = new Map(o.files.map((f) => [`${f.commit}:${f.path}`, f.members]));
  const texts = readObjects(repo, unique);
  const T = { tp: 0, ours: 0, oracle: 0, extra: /** @type {string[]} */ ([]), missed: /** @type {string[]} */ ([]) };
  console.log('PR       files  ours  oracle  precision  recall');
  for (const { pr, files } of perPr) {
    const ours = [];
    const theirs = [];
    for (const f of files) {
      const side = (/** @type {string} */ sha, /** @type {string} */ p) => {
        const name = `${sha}:${p}`;
        let mine = [];
        try { mine = candidateOf(outlineOf, texts.get(name) || '', p); } catch { /* listed as missed rows */ }
        return { mine, roslyn: oracleBy.get(name) || [] };
      };
      const b = f.status === 'A' ? { mine: [], roslyn: [] } : side(pr.base, f.oldPath);
      const h = f.status === 'D' ? { mine: [], roslyn: [] } : side(pr.head, f.path);
      ours.push(...rowsOf(f, b.mine, h.mine));
      theirs.push(...rowsOf(f, b.roslyn, h.roslyn));
    }
    const theirIds = new Set(theirs.map((r) => r.id));
    const ourIds = new Set(ours.map((r) => r.id));
    const extra = ours.filter((r) => !theirIds.has(r.id));
    const missed = theirs.filter((r) => !ourIds.has(r.id));
    const tp = ours.length - extra.length;
    T.tp += tp; T.ours += ours.length; T.oracle += theirs.length;
    T.extra.push(...extra.map((r) => `#${pr.number} ${r.id} at ${r.line}`));
    T.missed.push(...missed.map((r) => `#${pr.number} ${r.id} at ${r.line}`));
    console.log(`#${String(pr.number).padEnd(7)} ${String(files.length).padStart(5)} ${String(ours.length).padStart(5)} ${String(theirs.length).padStart(7)}  ${pct(tp, ours.length).padStart(9)} ${pct(tp, theirs.length).padStart(7)}`);
  }
  console.log(`total          ${String(T.ours).padStart(5)} ${String(T.oracle).padStart(7)}  ${pct(T.tp, T.ours).padStart(9)} ${pct(T.tp, T.oracle).padStart(7)}`);
  for (const [title, xs] of [['extra (ours, not Roslyn\'s)', T.extra], ['missed (Roslyn\'s, not ours)', T.missed]]) {
    console.log(`${title}: ${xs.length}`);
    for (const x of /** @type {string[]} */ (xs).slice(0, MAX_LISTED)) console.log(`  ${x}`);
  }
  return T.tp === T.ours && T.tp >= 0.98 * T.oracle;
}

/**
 * Oracle (a)'s changed-member rows of each PR (`{ number, head, base }`, as `prMode` computes
 * them over the oracle's members), with each row's member kind and, for a changed row, its
 * header change (`base → head`, the oracle's header texts) or null.
 * @param {string} repo @param {{ number: number, head: string, base: string }[]} prs @param {string} tools @param {string} [name]
 * @returns {Map<number, any[]>}
 */
function oracleRowsOf(repo, prs, tools, name) {
  const perPr = prs.map((pr) => ({ pr, files: changedFiles(repo, pr).map((f) => ({ ...f, hunks: hunksOf(repo, pr, f) })) }));
  /** @type {string[]} */
  const list = [];
  for (const { pr, files } of perPr) {
    for (const f of files) {
      if (f.status !== 'A') list.push(`${pr.base}:${f.oldPath}`);
      if (f.status !== 'D') list.push(`${pr.head}:${f.path}`);
    }
  }
  const o = oracle({ repo, tools, what: { list: [...new Set(list)] }, ...(name ? { name } : {}) });
  console.log(`oracle (a): ${o.files.length} file versions, ${o.cached ? 'cached' : 'computed'} in ${(o.ms / 1000).toFixed(1)} s`);
  const oracleBy = new Map(o.files.map((f) => [`${f.commit}:${f.path}`, f.members]));
  const out = new Map();
  for (const { pr, files } of perPr) {
    const rows = [];
    for (const f of files) {
      const b = f.status === 'A' ? [] : oracleBy.get(`${pr.base}:${f.oldPath}`) || [];
      const h = f.status === 'D' ? [] : oracleBy.get(`${pr.head}:${f.path}`) || [];
      rows.push(...rowsOf(f, b, h));
    }
    out.set(pr.number, rows);
  }
  return out;
}

// ---- 3. signatures (C2) ---------------------------------------------------------------------

const SIG_KINDS = new Set(['method', 'constructor', 'static-constructor', 'primary-constructor']);
const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * src/languages/csharp/signature.js against the oracle: every method and constructor's member
 * text (the oracle's span) parsed, and its name, explicit interface, modifiers, attributes,
 * type parameters, return type, parameters (name, type, modifiers, default, attributes, key
 * type), the key's parameter text, the header and the body kind compared.
 * @param {string} repo @param {string} commit @param {string} tools @param {boolean} all also properties, indexers, operators, conversions
 */
function signatures(repo, commit, tools, all) {
  const sig = require('../../src/languages/csharp/signature');
  const o = oracle({ repo, tools, what: commit });
  const sha = git(repo, 'rev-parse', `${commit}^{commit}`).trim();
  const texts = readObjects(repo, o.files.map((f) => `${sha}:${f.path}`));
  const t0 = Date.now();
  /** @type {Record<string, { n: number, agreed: number }>} */
  const byKind = Object.create(null);
  /** @type {Map<string, string[]>} */
  const diffs = new Map();
  const note = (/** @type {string} */ field, /** @type {string} */ ex) => { if (!diffs.has(field)) diffs.set(field, []); /** @type {string[]} */ (diffs.get(field)).push(ex); };
  for (const f of o.files) {
    const text = /** @type {string} */ (texts.get(`${sha}:${f.path}`));
    for (const m of f.members) {
      if (!(SIG_KINDS.has(m.kind) || (all && m.kind !== 'top-level'))) continue;
      const k = (byKind[m.kind] ||= { n: 0, agreed: 0 });
      k.n++;
      const where = `${f.path}:${m.startLine} ${m.key}`;
      const decl = text.slice(m.start, m.end);
      const before = diffs.size ? [...diffs.values()].reduce((a, x) => a + x.length, 0) : 0;
      if (m.kind === 'primary-constructor') {
        const p = sig.parseCsharpParameterList(decl);
        if (!p) note('unparsed', `${where}: ${decl.slice(0, 100)}`);
        else comparePars(p.params, m.params, where, note, sig);
      } else {
        const p = sig.parseCsharpDeclaration(decl);
        if (!p) { note('unparsed', `${where}: ${decl.slice(0, 120).replace(/\s+/g, ' ')}`); } else {
          const kind = p.kind === 'constructor' && m.kind === 'static-constructor' ? 'static-constructor' : p.kind;
          if (kind !== m.kind) note('kind', `${where}: ours ${p.kind}`);
          if (p.name !== m.name) note('name', `${where}: ours ${p.name} | Roslyn ${m.name}`);
          if ((p.explicitInterface || undefined) !== m.explicitInterface) note('explicitInterface', `${where}: ours ${p.explicitInterface} | Roslyn ${m.explicitInterface}`);
          if (!same(p.modifiers, m.modifiers)) note('modifiers', `${where}: ours ${p.modifiers} | Roslyn ${m.modifiers}`);
          if (!same(p.attributes, m.attributes)) note('attributes', `${where}: ours ${JSON.stringify(p.attributes)} | Roslyn ${JSON.stringify(m.attributes)}`);
          if (!same(p.typeParameters, m.typeParameters)) note('typeParameters', `${where}: ours ${p.typeParameters} | Roslyn ${m.typeParameters}`);
          if (p.returns !== m.returns) note('returns', `${where}: ours ${p.returns} | Roslyn ${m.returns}`);
          if (p.header !== m.header) note('header', `${where}:\n      ours   ${p.header}\n      Roslyn ${m.header}`);
          if (p.body !== m.body) note('body', `${where}: ours ${p.body} | Roslyn ${m.body}`);
          comparePars(p.params, m.params, where, note, sig);
        }
      }
      const after = [...diffs.values()].reduce((a, x) => a + x.length, 0);
      if (after === before) k.agreed++;
    }
  }
  const total = Object.values(byKind).reduce((a, k) => a + k.n, 0);
  const agreed = Object.values(byKind).reduce((a, k) => a + k.agreed, 0);
  console.log(`signatures of ${path.basename(path.resolve(repo))} at ${sha.slice(0, 12)}: ${total} members, ${agreed} agree in every field (${pct(agreed, total)}), parsed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  for (const [kind, k] of Object.entries(byKind)) console.log(`  ${kind.padEnd(20)} ${String(k.n).padStart(6)} ${String(k.agreed).padStart(6)}`);
  for (const [field, xs] of diffs) {
    console.log(`${field}: ${xs.length}`);
    for (const x of xs.slice(0, MAX_LISTED)) console.log(`  ${x}`);
  }
  return agreed === total;
}

/**
 * @param {any[]} ours @param {any[]} theirs @param {string} where
 * @param {(field: string, ex: string) => void} note @param {any} sig
 */
function comparePars(ours, theirs, where, note, sig) {
  if (ours.length !== theirs.length) { note('param count', `${where}: ours ${ours.length} | Roslyn ${theirs.length}`); return; }
  for (let i = 0; i < ours.length; i++) {
    const a = ours[i];
    const b = theirs[i];
    for (const field of ['name', 'type', 'modifiers', 'default', 'attributes', 'keyType']) {
      if (!same(a[field], b[field])) note(`param ${field}`, `${where} #${i}: ours ${JSON.stringify(a[field])} | Roslyn ${JSON.stringify(b[field])}`);
    }
  }
  const keyText = theirs.map((p) => p.keyType).join(', ');
  if (sig.csharpKeyParams(ours) !== keyText) note('key params', `${where}: ours (${sig.csharpKeyParams(ours)})`);
}

/**
 * Members whose header changed in the PRs: base and head versions paired by key (J-D3 pairing),
 * the header texts (the oracle's) differ; each pair's `csharpKindsOf` printed for checking by
 * hand.
 * @param {string} repo @param {string} commit @param {number[]} numbers @param {string} tools
 */
function headerKinds(repo, commit, numbers, tools) {
  const sig = require('../../src/languages/csharp/signature');
  const prs = resolvePrs(repo, commit, numbers);
  const perPr = prs.map((pr) => ({ pr, files: changedFiles(repo, pr) }));
  /** @type {string[]} */
  const list = [];
  for (const { pr, files } of perPr) {
    for (const f of files) {
      if (f.status !== 'A') list.push(`${pr.base}:${f.oldPath}`);
      if (f.status !== 'D') list.push(`${pr.head}:${f.path}`);
    }
  }
  const unique = [...new Set(list)];
  const o = oracle({ repo, tools, what: { list: unique } });
  const oracleBy = new Map(o.files.map((f) => [`${f.commit}:${f.path}`, f.members]));
  const texts = readObjects(repo, unique);
  const side = (/** @type {string} */ name, /** @type {any} */ m) => {
    const text = texts.get(name) || '';
    const decl = text.slice(m.start, m.end);
    if (m.kind === 'primary-constructor') {
      const pl = sig.parseCsharpParameterList(decl);
      return { sig: pl ? pl.sig : null, header: m.header, modifiers: ['public'] };
    }
    const p = sig.parseCsharpDeclaration(decl);
    return { sig: p ? p.sig : null, header: p ? p.header : m.header, modifiers: p ? p.modifiers : m.modifiers };
  };
  let n = 0;
  for (const { pr, files } of perPr) {
    for (const f of files) {
      if (f.status === 'A' || f.status === 'D') continue;
      const bName = `${pr.base}:${f.oldPath}`;
      const hName = `${pr.head}:${f.path}`;
      const base = oracleBy.get(bName) || [];
      const head = paired(base, oracleBy.get(hName) || []);
      const byKey = new Map(base.map((/** @type {any} */ m) => [m.key, m]));
      for (const h of head) {
        const b = byKey.get(h.key);
        if (!b || b.header === h.header || h.kind === 'top-level') continue;
        n++;
        const bs = side(bName, b);
        const hs = side(hName, h);
        const kinds = sig.csharpKindsOf(bs, hs).map((/** @type {any} */ k) => k.id);
        console.log(`#${pr.number} ${f.path} ${h.key} (${h.kind})\n    - ${b.header}\n    + ${h.header}\n    kinds: ${kinds.join(', ') || '(none)'}${bs.sig && hs.sig ? '' : ' [header fallback]'}`);
      }
    }
  }
  console.log(`${n} members with a changed header`);
}

/**
 * `--fixture-keys`: each fixture's member keys against its expected file.
 * @param {string} tools @param {boolean} write @returns {boolean}
 */
function fixtureKeys(tools, write) {
  const dir = path.join(ORACLE_SRC, 'fixtures');
  const dll = ensureOracle(tools, toolHash());
  let ok = true;
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.cs')).sort()) {
    const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'csharp-fixture-'));
    try {
      fs.copyFileSync(path.join(dir, name), path.join(tmp, name));
      const g = (/** @type {string[]} */ ...a) => execFileSync('git', ['-C', tmp, '-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgsign=false', ...a], { stdio: 'pipe' });
      g('init', '-q');
      g('add', name);
      g('commit', '-q', '-m', 'fixture');
      const out = path.join(tmp, 'oracle.json');
      execFileSync(path.join(tools, 'dotnet', 'dotnet'), [dll, tmp, 'HEAD', out], { env: dotnetEnv(tools), stdio: ['ignore', 'inherit', 'inherit'], timeout: ORACLE_DEADLINE_MS });
      const file = JSON.parse(fs.readFileSync(out, 'utf8')).files[0];
      const actual = file.members.map((/** @type {any} */ m) => `${m.kind} ${m.key}`);
      const expPath = path.join(dir, name.replace(/\.cs$/, '.expected.json'));
      if (write) { fs.writeFileSync(expPath, `${JSON.stringify({ diagnostics: file.diagnostics, members: actual }, null, 2)}\n`); console.log(`${name}: wrote ${actual.length} keys`); continue; }
      const expected = fs.existsSync(expPath) ? JSON.parse(fs.readFileSync(expPath, 'utf8')) : { diagnostics: 0, members: [] };
      const missing = expected.members.filter((/** @type {string} */ k) => !actual.includes(k));
      const extra = actual.filter((/** @type {string} */ k) => !expected.members.includes(k));
      const same = missing.length === 0 && extra.length === 0 && actual.join('\n') === expected.members.join('\n') && file.diagnostics === expected.diagnostics;
      console.log(`${name}: ${actual.length} keys, ${same ? 'as expected' : 'DIFFERENT'} (parse errors ${file.diagnostics})`);
      for (const k of missing) console.log(`  - ${k}`);
      for (const k of extra) console.log(`  + ${k}`);
      if (!same && !missing.length && !extra.length) console.log('  (order or parse-error count differs)');
      ok = ok && same;
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return ok;
}

// ---- the caller check (C8a): `--syntactic --callers [--preview]` ---------------------------
//
// The syntax index (src/languages/csharp/syntactic-index.js) over every C# file of the tree at
// --commit outside bin/obj (the CLI's scope, C-D8; test projects included, as the CLI), read
// from git objects; implicit usings and Razor/XAML projects from the tree's .csproj files as
// the provider reads them (`projectFacts`). `--preview`: the same files, built as the preview
// builds its index (`partial`, the web SDK's implicit usings): no answer may be complete.
// Targets: every method and constructor the index declares in a non-test file. Compared with
// the semantic oracle (C0a-2, `--oracle <json>`, default the cached run at the commit) by call site
// (target key + target file + site file + site offset): precision = our non-test call sites
// that are an oracle edge of that target (any `via`: a call bound to an interface or virtual
// member is a direct row of that member); recall over the oracle's direct edges (`via` absent,
// kinds invocation, object-creation, initializer) whose target the index declares; edges with
// `via` (through an interface or override) reported apart. C8b's labelled sites (a call the index
// resolved to an interface member or base method the target implements or overrides, not to the
// target) are scored as may-calls: the oracle binds that site to a member (`via` interface or
// override-base) whose implementations or overrides (transitively) include the target; reported
// by the oracle's implementation count. Misses on an answer marked complete must be 0.

/**
 * The cached semantic oracle run (test/csharp-semantic-oracle/run.sh) for this commit and the
 * oracle's current sources: `semantic-<name>-<sha12>-<toolhash>.json`, toolhash as run.sh computes it.
 * @param {string} tools @param {string} repo @param {string} commit @returns {string}
 */
function semanticCacheFor(tools, repo, commit) {
  const dir = path.join(tools, 'cache');
  const sha = execFileSync('git', ['-C', repo, 'rev-parse', commit], { encoding: 'utf8' }).trim().slice(0, 12);
  const oracle = path.join(__dirname, '..', 'csharp-semantic-oracle');
  const srcs = [path.join(oracle, 'Program.cs'), path.join(oracle, 'SemanticOracle.csproj'), path.join(__dirname, '..', 'csharp-syntax-oracle', 'Program.cs')];
  const hash = crypto.createHash('sha256').update(Buffer.concat(srcs.map((f) => fs.readFileSync(f)))).digest('hex').slice(0, 12);
  const found = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.startsWith('semantic-') && f.endsWith(`-${sha}-${hash}.json`));
  if (found.length !== 1) throw new Error(`${found.length ? 'several' : 'no'} cached semantic oracle runs for ${sha} (tool ${hash}) in ${dir}: run test/csharp-semantic-oracle/run.sh first, or pass --oracle <json>`);
  return path.join(dir, found[0]);
}

/**
 * The semantic oracle's edges indexed for scoring (shared by the caller check and the editor
 * mode): sites by target, direct and `via` edges by target, implementations and overrides
 * (transitive) of each interface or virtual member by `file|key`, `via` edges by site and by
 * the implementation they may run, property and indexer sites.
 * @param {any} o the oracle's JSON
 */
function semanticIndexOf(o) {
  const SITE_KINDS = CALL_SITE_KINDS;
  /** @type {Map<string, any>} */
  const oracleSites = new Map();
  /** @type {Map<string, any[]>} */
  const directByTarget = new Map();
  /** @type {Map<string, any[]>} */
  const viaByTarget = new Map();
  /** @type {Map<string, Set<string>>} */
  const implsOf = new Map();
  for (const i of o.interfaces || []) implsOf.set(`${i.file}|${i.member}`, new Set(i.implementations.map((/** @type {any} */ x) => `${x.file}|${x.key}`)));
  /** @type {Map<string, string[]>} */
  const overridesOf = new Map();
  for (const v of o.overrides || []) overridesOf.set(`${v.file}|${v.member}`, v.overrides.map((/** @type {any} */ x) => `${x.file}|${x.key}`));
  for (const k of overridesOf.keys()) {
    const all = new Set();
    const stack = [...(overridesOf.get(k) || [])];
    while (stack.length) { const x = /** @type {string} */ (stack.pop()); if (all.has(x)) continue; all.add(x); stack.push(...(overridesOf.get(x) || [])); }
    implsOf.set(k, new Set([...(implsOf.get(k) || []), ...all]));
  }
  // An interface member's implementation may itself be overridden (`IGroupState.M` →
  // `AbstractGroupState.M`, overridden by `IdleGroupState.M`): the call may run those too.
  for (const i of o.interfaces || []) {
    const set = /** @type {Set<string>} */ (implsOf.get(`${i.file}|${i.member}`));
    for (const impl of [...set]) for (const x of implsOf.get(impl) || []) set.add(x);
  }
  /** @type {Map<string, any[]>} Oracle via edges by site. */
  const viaAtSite = new Map();
  /** @type {Map<string, any[]>} Oracle via edges by the implementation or override they may run. */
  const viaByImpl = new Map();
  // Property and indexer reads and writes (C8b), by target and site.
  /** @type {Set<string>} */
  const propSites = new Set();
  for (const e of o.edges) {
    if (/^property-/.test(e.kind) && !isTestPath(e.file)) propSites.add(`${e.targetFile}|${e.target}|${e.file}|${e.start}`);
  }
  for (const e of o.edges) {
    if (!SITE_KINDS.has(e.kind) || isTestPath(e.file) || isTestPath(e.targetFile)) continue;
    if (e.via) {
      const sk = `${e.file}|${e.start}`;
      if (!viaAtSite.has(sk)) viaAtSite.set(sk, []);
      /** @type {any[]} */ (viaAtSite.get(sk)).push(e);
      for (const impl of implsOf.get(`${e.targetFile}|${e.target}`) || []) {
        if (!viaByImpl.has(impl)) viaByImpl.set(impl, []);
        /** @type {any[]} */ (viaByImpl.get(impl)).push(e);
      }
    }
    const tk = `${e.targetFile}|${e.target}`;
    oracleSites.set(`${tk}|${e.file}|${e.start}`, e);
    const into = e.via ? viaByTarget : directByTarget;
    if (!into.has(tk)) into.set(tk, []);
    /** @type {any[]} */ (into.get(tk)).push(e);
  }
  return { oracleSites, directByTarget, viaByTarget, implsOf, viaAtSite, viaByImpl, propSites };
}

/** The implementation-count bucket of a may-call site. @param {any[]} es the oracle's via edges there that may run the member */
const implsBucket = (es) => { const n = es.length ? Number(es[0].implementations || es[0].overrides || 1) : 0; return !es.length ? 'none' : n <= 1 ? '1' : n <= 5 ? '2-5' : '6+'; };
const CALL_SITE_KINDS = new Set(['invocation', 'object-creation', 'initializer']);

/** @param {string} repo @param {string} commit @param {string} oracleFile @param {boolean} preview */
function callersCheck(repo, commit, oracleFile, preview) {
  const { createCsharpSyntacticIndex, WEB_IMPLICIT_USINGS } = require('../../src/languages/csharp/syntactic-index');
  const { projectFacts, NOT_SOURCE_DIRS } = require('../../src/languages/csharp/provider');
  const sha = git(repo, 'rev-parse', commit).trim();
  const all = git(repo, 'ls-tree', '-r', '--name-only', sha).split('\n').filter(Boolean);
  const csFiles = all.filter((p) => /\.cs$/.test(p) && !path.posix.dirname(p).split('/').some((d) => NOT_SOURCE_DIRS.has(d)));
  const projects = all.filter((p) => /\.csproj$/i.test(p));
  const t0 = Date.now();
  const texts = readObjects(repo, [...csFiles, ...projects].map((p) => `${sha}:${p}`));
  const readMs = Date.now() - t0;
  const read = (/** @type {string} */ rel) => texts.get(`${sha}:${rel}`) ?? null;
  const facts = projectFacts(projects, all, read);
  const sources = csFiles.map((p) => ({ path: p, text: /** @type {string} */ (read(p)) })).filter((s) => s.text != null);
  const t1 = Date.now();
  const idx = createCsharpSyntacticIndex(sources, preview
    ? { scope: 'the tree, as the preview', partial: true, implicitUsings: WEB_IMPLICIT_USINGS }
    : { scope: 'the tree', projects, projectUsings: facts.usingsByProject, uiDirs: facts.uiDirs });
  const buildMs = Date.now() - t1;
  const o = JSON.parse(fs.readFileSync(oracleFile, 'utf8'));
  if (o.commit && !sha.startsWith(String(o.commit).slice(0, 12)) && !String(o.commit).startsWith(sha.slice(0, 12))) {
    console.error(`oracle commit ${o.commit} is not ${sha}`);
    process.exit(2);
  }
  const lineOfSite = new Map();
  /** @param {string} rel @param {number} off */
  const lineAt = (rel, off) => {
    if (!lineOfSite.has(rel)) lineOfSite.set(rel, lineIndex(/** @type {string} */ (read(rel))));
    return lineOfSite.get(rel)(off);
  };
  const { oracleSites, directByTarget, viaByTarget, implsOf, viaAtSite, viaByImpl, propSites } = semanticIndexOf(o);
  const t2 = Date.now();
  let targets = 0;
  let complete = 0;
  let ours = 0;
  let hits = 0;
  let keyAgree = 0;
  let oracleDirect = 0;
  let found = 0;
  let viaTotal = 0;
  let viaFound = 0;
  let sameArity = 0;
  let outsideOracle = 0;
  let labelledSites = 0;
  let labelledRows = 0;
  let labelledMay = 0;
  let throughTotal = 0;
  let throughFound = 0;
  let extensionIncomplete = 0;
  /** @type {Record<string, { sites: number, may: number }>} */
  const byImpls = Object.create(null);
  /** @type {string[]} */
  const labelledWrong = [];
  const projectDirs = o.projects.map((/** @type {any} */ p) => path.posix.dirname(p.path)).map((/** @type {string} */ d) => (d === '.' ? '' : d));
  const inOracle = (/** @type {string} */ rel) => projectDirs.some((/** @type {string} */ d) => d === '' || rel.startsWith(`${d}/`));
  /** @type {string[]} */
  const fps = [];
  /** @type {string[]} */
  const missesOnComplete = [];
  /** @type {Record<string, number>} */
  const missReasons = Object.create(null);
  /** @type {Record<string, number>} */
  const incompleteBy = Object.create(null);
  let propOurs = 0;
  let propHits = 0;
  let propComplete = 0;
  /** @type {string[]} */
  const propFps = [];
  for (const rec of idx.byFile.values()) {
    if (isTestPath(rec.rel) || !inOracle(rec.rel)) continue;
    for (const d of rec.defs) {
      if (d.member === 'property' || d.member === 'indexer') {
        const a = idx.callersOfWithStatus({ file: rec.file, name: d.name, pos: d.namePos });
        if (!a.incompleteReason) propComplete++;
        for (const c of a.callers) {
          if (isTestPath(c.file) || !inOracle(c.file)) continue;
          for (const st of c.callSites) {
            propOurs++;
            if (propSites.has(`${rec.rel}|${d.key}|${c.file}|${st.start}`)) propHits++;
            else propFps.push(`${c.label} → ${d.key}  (${c.file}:${lineAt(c.file, st.start)}: ${String(read(c.file)).split('\n')[lineAt(c.file, st.start) - 1].trim().slice(0, 110)})`);
          }
        }
        continue;
      }
      if (!['method', 'constructor', 'primary-constructor'].includes(d.member)) continue;
      targets++;
      const tk = `${rec.rel}|${d.key}`;
      const a = idx.callersOfWithStatus({ file: rec.file, name: d.name, pos: d.namePos });
      const unresolved = idx.unresolvedCallsTo({ name: d.name });
      const isComplete = !a.incompleteReason && !unresolved;
      if (isComplete) complete++;
      if (/an extension method/.test(a.incompleteReason || '')) extensionIncomplete++;
      else for (const r of [...(a.incompleteReason ? a.incompleteReason.split('; ') : []), ...(unresolved ? ['unresolved calls of the name'] : [])]) {
        const k = r.replace(/`[^`]*`/g, '`…`').replace(/\d+/g, 'N').slice(0, 60);
        incompleteBy[k] = (incompleteBy[k] || 0) + 1;
      }
      /** @type {Set<string>} */
      const mine = new Set();
      /** @type {Set<string>} */
      const mineThrough = new Set();
      for (const c of a.callers) {
        if (c.via) labelledRows++;
        const crel = c.file;
        if (isTestPath(crel)) continue;
        // A file of no project the oracle loaded (`fuzz/…`): it has no edges to compare.
        if (!inOracle(crel)) { outsideOracle += c.callSites.length; continue; }
        const callerRec = idx.byFile.get(c.file);
        const callerKey = callerRec && callerRec.byPos.get(c.pos) ? callerRec.byPos.get(c.pos).key : null;
        for (const s of c.callSites) {
          // A site the index bound to another member (an interface member or a base method):
          // a may-call through dispatch, scored apart.
          const bound = idx.targetsAt(c.file, s.start);
          if (Array.isArray(bound) && !bound.includes(d)) {
            labelledSites++;
            mineThrough.add(`${crel}|${s.start}`);
            const es = (viaAtSite.get(`${crel}|${s.start}`) || []).filter((e) => (implsOf.get(`${e.targetFile}|${e.target}`) || new Set()).has(tk));
            const bucket = implsBucket(es);
            byImpls[bucket] = byImpls[bucket] || { sites: 0, may: 0 };
            byImpls[bucket].sites++;
            if (es.length) { labelledMay++; byImpls[bucket].may++; } else labelledWrong.push(`${c.label} → ${d.key} [${c.text || 'mixed row'}]  (${crel}:${lineAt(crel, s.start)}: ${String(read(crel)).split('\n')[lineAt(crel, s.start) - 1].trim().slice(0, 110)})`);
            continue;
          }
          ours++;
          const sk = `${tk}|${crel}|${s.start}`;
          mine.add(sk);
          const e = oracleSites.get(sk);
          if (e) { hits++; if (e.caller === callerKey || (e.caller == null && callerKey == null)) keyAgree++; continue; }
          // Listed for every overload of one argument count while Roslyn chose another one:
          // counted apart, and the answer must say so (as java-verify.js).
          const hit = idx.targetsAt(c.file, s.start);
          if (Array.isArray(hit) && hit.length > 1 && /several overloads with the same number of arguments/.test(a.incompleteReason || '')) { sameArity++; continue; }
          fps.push(`${c.label} → ${d.key}  (${crel}:${lineAt(crel, s.start)}: ${String(read(crel)).split('\n')[lineAt(crel, s.start) - 1].trim().slice(0, 110)})`);
        }
      }
      for (const e of directByTarget.get(tk) || []) {
        oracleDirect++;
        if (mine.has(`${tk}|${e.file}|${e.start}`)) { found++; continue; }
        if (isComplete) missesOnComplete.push(`${e.caller} → ${d.key}  (${e.file}:${e.line})`);
        const why = a.incompleteReason ? 'incomplete' : unresolved ? 'unresolved' : 'complete';
        missReasons[`${e.kind}/${why}`] = (missReasons[`${e.kind}/${why}`] || 0) + 1;
      }
      for (const e of viaByTarget.get(tk) || []) { viaTotal++; if (mine.has(`${tk}|${e.file}|${e.start}`)) viaFound++; }
      for (const e of viaByImpl.get(tk) || []) { if (e.kind !== 'invocation') continue; throughTotal++; if (mineThrough.has(`${e.file}|${e.start}`)) throughFound++; }
    }
  }
  const queryMs = Date.now() - t2;
  console.log(`caller check (${preview ? 'preview: the tree as the preview indexes it' : 'CLI: the tree'}) at ${sha.slice(0, 12)}; oracle ${path.basename(oracleFile)}`);
  console.log(`index: ${idx.size} files indexed, ${idx.skipped} skipped; read ${readMs} ms, build ${buildMs} ms, queries ${queryMs} ms; implicit usings ${facts.usings.length}, Razor/XAML projects ${facts.uiDirs.length}`);
  console.log(`targets (non-test methods and constructors): ${targets}; complete answers ${complete} (${pct(complete, targets)}); hit by the undeclared-base rule ${idx.undeclaredBase.size}`);
  console.log(`direct precision ${pct(hits, ours - sameArity)} on unambiguous rows (${hits}/${ours - sameArity} call sites; caller keys equal on ${keyAgree}); ${pct(hits, ours)} with the ${sameArity} same-arity rows counted; recall ${pct(found, oracleDirect)} (${found}/${oracleDirect} direct oracle edges)`);
  console.log(`call sites in files of no project the oracle loaded (not compared): ${outsideOracle}`);
  console.log(`edges through an interface or an override: ${viaFound}/${viaTotal} found as direct rows of the dispatched member`);
  console.log(`C8b labelled (through) sites: ${labelledSites} on ${labelledRows} labelled rows; may-call ${pct(labelledMay, labelledSites)} (${labelledMay}/${labelledSites}); by the oracle's implementation count ${JSON.stringify(byImpls)}`);
  console.log(`C8b recall of calls through an interface or override on their implementations: ${pct(throughFound, throughTotal)} (${throughFound}/${throughTotal} invocations)`);
  console.log(`extension methods incomplete for that reason: ${extensionIncomplete}`);
  console.log(`properties and indexers (C8b): ${propHits}/${propOurs} sites are oracle property edges (${pct(propHits, propOurs)}); complete answers ${propComplete} (must be 0); not oracle edges (${propFps.length}):`);
  for (const f of propFps.slice(0, 25)) console.log(`  ${f}`);
  console.log(`misses by kind/answer: ${JSON.stringify(missReasons)}`);
  console.log(`incomplete reasons (targets): ${JSON.stringify(Object.entries(incompleteBy).sort((x, y) => y[1] - x[1]).slice(0, 14))}`);
  console.log(`false positives (${fps.length}):`);
  for (const f of fps) console.log(`  ${f}`);
  console.log(`labelled sites that are not may-calls (${labelledWrong.length}, must be 0):`);
  for (const f of labelledWrong.slice(0, 40)) console.log(`  ${f}`);
  console.log(`misses on an answer marked complete (${missesOnComplete.length}, must be 0):`);
  for (const m of missesOnComplete.slice(0, 60)) console.log(`  ${m}`);
  if (preview && complete) console.log(`FAIL: ${complete} complete answer(s) in the preview`);
  return ours > 0 && hits / (ours - sameArity) >= 0.95 && !missesOnComplete.length && !labelledWrong.length && (!preview || !complete);
}

// ---- C7: the editor's path over a corpus of merged PRs: `--prepare`, `--editor` -----------------
//
// The corpus (`--corpus`, default <scratchpad>/corpora/csharp-verify-corpus.json): PRs
// `{ number, head, base, entry, buildState, members }` in build-file-state order. `--repo` is a
// dedicated clone sharing the main clone's objects (alternates); every git command here runs
// with GIT_NO_LAZY_FETCH=1. Caches are named after the clone without a `-verify` suffix, so the
// dedicated clone reuses the main clone's (`--cache-name` overrides).
//
// `--prepare [--fetch]` (C7-P, once, resumable: the oracles are cached by commit):
//   1. the blobs the heads' trees and the PRs' base sides need that are missing; `--fetch` gets
//      exactly those into the clone the alternates point at (one id first, then the rest, then
//      a re-check: 0 missing), else it stops;
//   2. oracle (a)'s changed rows of each PR must name each of the corpus's `members`;
//   3. per PR: checkout head, `dotnet restore <entry>` when the build-file state changed (a
//      stop when the NuGet folder grows past 1 GiB), the semantic oracle (run.sh, cached), its
//      health beside the pin's; a head with a workspace diagnostic the pin lacks stops;
//   4. back to the starting commit, clean check.
// `--editor [--prs n,n]` (C7a/C7b): per PR one loop (oracles from `--prepare`'s cache): checkout
// head → restore if the state changed → a fresh Roslyn on `entry` → `recheckSessionIndexes()` →
// `analyze()` in `pr` mode on the editor's path (as csharp-e2e.js) → close Roslyn → score. An
// overall 15 min kill timer and a 3 min per-PR deadline; `finally` and SIGINT close Roslyn,
// dispose the index pool and return to the starting commit. `C7_CONCURRENCY` sets the
// pipeline's concurrency, `C7_ROWS=1` prints each changed row.
// Scoring (sites by the semantic oracle at the head, `semanticIndexOf`, shared with the caller
// check): a site matches an oracle edge in its file whose [start,end) overlaps it; TP = an edge
// to the member; may-call = a `via` edge whose implementations or overrides hold the member;
// else FP (same-arity overload rows counted apart), printed with what the oracle bound there.
// FN = the oracle's direct edges to the member no site of ours matched. Exit 0 only when the
// changed members are 100% precise with recall >= 98%, every header change has a kind other
// than `body`, no miss sits on a complete answer, every labelled row's sites are may-calls,
// no row is shown as fine with a caller the PR did not update, and direct precision is 100%.

const C7_RUN_DEADLINE_MS = 15 * 60 * 1000;
const C7_PR_DEADLINE_MS = 3 * 60 * 1000;
const NUGET_GUARD_KIB = 1024 * 1024;
const BUILD_FILE = /(^|\/)([^/]+\.csproj|Directory\.Packages\.props|Directory\.Build\.props|global\.json|nuget\.config)$/i;
const RESTORED_MARK = 'it-c7-restored-state';
const NO_LAZY = { ...process.env, GIT_NO_LAZY_FETCH: '1' };

/** git without lazy fetching. @param {string} repo @param {string[]} args @param {string} [input] */
const gitNL = (repo, args, input) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, env: NO_LAZY, ...(input !== undefined ? { input } : {}) });
const secs = (/** @type {number} */ ms) => `${(ms / 1000).toFixed(1)}s`;

/** @param {string} file @param {number[]} only */
function readCorpus(file, only) {
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  return all.filter((/** @type {any} */ p) => !only.length || only.includes(p.number));
}

/** @param {string} repo */
function cleanCheck(repo) {
  const st = gitNL(repo, ['status', '--porcelain', '--untracked-files=no']).trim();
  if (st) throw new Error(`${repo} has uncommitted changes:\n${st.slice(0, 500)}`);
}

/** The blob ids the heads' trees (against `pin`) and the PRs' changed files need, missing ones apart. @param {string} repo @param {any[]} corpus @param {string} pin */
function blobsNeeded(repo, corpus, pin) {
  const ids = new Set();
  const add = (/** @type {string} */ a, /** @type {string} */ b, /** @type {boolean} */ both) => {
    for (const l of gitNL(repo, ['diff', '--raw', '--no-abbrev', '-r', '--no-renames', a, b]).split('\n')) {
      const m = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) /.exec(l);
      if (!m) continue;
      if (m[2] !== '160000' && !/^0+$/.test(m[4])) ids.add(m[4]);
      if (both && m[1] !== '160000' && !/^0+$/.test(m[3])) ids.add(m[3]);
    }
  };
  for (const pr of corpus) { add(pin, pr.head, false); add(pr.base, pr.head, true); }
  const list = [...ids];
  const out = gitNL(repo, ['cat-file', '--batch-check'], `${list.join('\n')}\n`);
  const missing = out.split('\n').filter((l) => l.endsWith(' missing')).map((l) => l.split(' ')[0]);
  return { all: list.length, missing };
}

/** Fetches `ids` into the clone the alternates point at (its promisor remote). @param {string} repo @param {string[]} ids */
function fetchBlobs(repo, ids) {
  const alt = fs.readFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), 'utf8').trim().split('\n')[0];
  const source = path.dirname(path.dirname(alt));
  const sizeKiB = () => Number((/size-pack: (\d+)/.exec(execFileSync('git', ['-C', source, 'count-objects', '-v'], { encoding: 'utf8' })) || [])[1] || 0);
  const before = sizeKiB();
  const fetch = (/** @type {string[]} */ xs) => {
    const t0 = Date.now();
    // The form git's own lazy fetch uses: no negotiation (the ids are blobs, not commits).
    execFileSync('git', ['-C', source, '-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--no-tags', '--recurse-submodules=no', '--no-write-fetch-head', '--filter=blob:none', 'origin', '--stdin'], { input: `${xs.join('\n')}\n`, stdio: ['pipe', 'inherit', 'inherit'] });
    return Date.now() - t0;
  };
  console.log(`fetch trial: 1 blob in ${secs(fetch(ids.slice(0, 1)))}`);
  if (ids.length > 1) console.log(`fetch: ${ids.length - 1} blobs in ${secs(fetch(ids.slice(1)))}`);
  console.log(`packs of the shared clone: ${before} KiB → ${sizeKiB()} KiB (+${sizeKiB() - before} KiB)`);
}

/** Size of a folder in KiB (`du -sk`). @param {string} dir */
const duKiB = (dir) => { try { return Number(execFileSync('du', ['-sk', dir], { encoding: 'utf8' }).split('\t')[0]); } catch { return 0; } };

/**
 * `dotnet restore <entry>` unless the clone's last restore was of this build-file state.
 * Stops (throws) when the NuGet folder grows past the guard during the restore.
 * @param {string} repo @param {any} pr @param {string} tools @returns {Promise<{ ms: number, grewKiB: number } | null>}
 */
async function restoreIfNeeded(repo, pr, tools) {
  const mark = path.join(repo, '.git', RESTORED_MARK);
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === pr.buildState) return null;
  const nuget = path.join(tools, 'nuget');
  const before = duKiB(nuget);
  const t0 = Date.now();
  const { spawn } = require('child_process');
  const child = spawn(path.join(tools, 'dotnet', 'dotnet'), ['restore', pr.entry, '-nologo', '-v', 'q'], { cwd: repo, env: dotnetEnv(tools), stdio: ['ignore', 'inherit', 'inherit'] });
  let tripped = 0;
  const poll = setInterval(() => {
    const grew = duKiB(nuget) - before;
    if (grew > NUGET_GUARD_KIB) { tripped = grew; child.kill('SIGKILL'); }
  }, 10000);
  const code = await new Promise((resolve) => child.on('exit', resolve));
  clearInterval(poll);
  if (tripped) throw new Error(`restore stopped: the NuGet folder grew ${Math.round(tripped / 1024)} MiB (guard 1 GiB)`);
  if (code !== 0) throw new Error(`dotnet restore ${pr.entry} at #${pr.number}: exit ${code}`);
  fs.writeFileSync(mark, pr.buildState);
  return { ms: Date.now() - t0, grewKiB: duKiB(nuget) - before };
}

/** A workspace diagnostic with absolute paths cut to their last two segments. @param {string} m */
const normDiag = (m) => m.replace(/\/\S+\/([^/\s]+\/[^/\s]+)/g, '…/$1');

/** The semantic oracle's health. @param {any} o */
const healthOf = (o) => ({
  projects: o.projects.length,
  projectErrors: o.projects.reduce((/** @type {number} */ a, /** @type {any} */ p) => a + p.errors, 0),
  workspace: (o.diagnostics.workspace || []).map(normDiag),
  declarationErrors: o.diagnostics.declarationErrors,
  bindErrors: o.diagnostics.bindErrors,
  unresolved: (o.skipped || {}).unresolved || 0,
  edges: o.edges.length,
});

/** @param {string} repo @param {string} sha */
const checkout = (repo, sha) => gitNL(repo, ['checkout', '-q', '--detach', sha]);

/** @param {string} repo @param {any[]} corpus @param {string} tools @param {string} cacheName @param {boolean} doFetch */
async function prepareMode(repo, corpus, tools, cacheName, doFetch) {
  const t0 = Date.now();
  cleanCheck(repo);
  const pin = gitNL(repo, ['rev-parse', 'HEAD']).trim();
  let ok = true;
  try {
    // 1. blobs
    let need = blobsNeeded(repo, corpus, pin);
    console.log(`blobs: ${need.all} needed by the heads and the PRs' files, ${need.missing.length} missing`);
    if (need.missing.length) {
      if (!doFetch) { console.log('missing blobs: pass --fetch to get exactly those'); return false; }
      fetchBlobs(repo, need.missing);
      need = blobsNeeded(repo, corpus, pin);
      console.log(`re-check: ${need.missing.length} missing`);
      if (need.missing.length) return false;
    }
    // 2. oracle (a): each corpus member named in its PR's rows
    const rowsBy = oracleRowsOf(repo, corpus, tools, cacheName);
    for (const pr of corpus) {
      const rows = rowsBy.get(pr.number) || [];
      const absent = (pr.members || []).filter((/** @type {string} */ m) => !rows.some((r) => r.id.split('#').slice(1).join('#').includes(m)));
      const status = rows.reduce((/** @type {Record<string, number>} */ a, r) => { const s = r.id.slice(r.id.lastIndexOf('|') + 1); a[s] = (a[s] || 0) + 1; return a; }, {});
      console.log(`#${pr.number}: ${rows.length} rows ${JSON.stringify(status)}; members ${(pr.members || []).length - absent.length}/${(pr.members || []).length}${absent.length ? `, NOT FOUND: ${absent.join(', ')}` : ''}`);
      if (absent.length) { ok = false; for (const r of rows) console.log(`    ${r.id}`); }
    }
    if (!ok) { console.log('a corpus member is not in its PR\'s rows: swap the PR for a runner-up'); return false; }
    // 3. per head: restore, semantic oracle, health
    const pinHealth = healthOf(JSON.parse(fs.readFileSync(semanticCacheFor(tools, repo, pin), 'utf8')));
    const pinDiags = new Set(pinHealth.workspace);
    console.log(`pin ${pin.slice(0, 12)} health ${JSON.stringify(pinHealth)}`);
    const runSh = path.join(__dirname, '..', 'csharp-semantic-oracle', 'run.sh');
    for (const pr of corpus) {
      checkout(repo, pr.head);
      const r = await restoreIfNeeded(repo, pr, tools);
      const o0 = Date.now();
      const file = execFileSync('bash', [runSh, repo, path.join(repo, pr.entry), cacheName], { encoding: 'utf8', env: { ...NO_LAZY, CSHARP_TOOLS: tools }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 15 * 60 * 1000 }).trim().split('\n').pop() || '';
      const h = healthOf(JSON.parse(fs.readFileSync(file, 'utf8')));
      const fresh = h.workspace.filter((/** @type {string} */ d) => !pinDiags.has(d));
      console.log(`#${pr.number} ${pr.head.slice(0, 12)} state ${pr.buildState}: restore ${r ? `${secs(r.ms)} (+${Math.round(r.grewKiB / 1024)} MiB NuGet)` : 'kept'}, oracle ${secs(Date.now() - o0)}; health ${JSON.stringify(h)}`);
      if (fresh.length) { console.log(`#${pr.number}: workspace diagnostics the pin lacks, stopping for a look:\n  ${fresh.join('\n  ')}`); return false; }
    }
    return ok;
  } finally {
    checkout(repo, pin);
    cleanCheck(repo);
    console.log(`back at ${pin.slice(0, 12)}, clean; wall ${secs(Date.now() - t0)}`);
  }
}

/** The .csproj folders a .sln names (Roslyn's view of the workspace). @param {string} repo @param {string} entry */
function slnProjectDirs(repo, entry) {
  const text = fs.readFileSync(path.join(repo, entry), 'utf8');
  const dirs = [];
  for (const m of text.matchAll(/"([^"]+\.csproj)"/g)) dirs.push(path.posix.dirname(m[1].replace(/\\/g, '/')));
  return dirs;
}

/** Head lines the PR touched, per file. @param {string} repo @param {any} pr */
function touchedLines(repo, pr) {
  /** @type {Map<string, Set<number>>} */
  const out = new Map();
  /** @type {string | null} */
  let file = null;
  for (const line of gitNL(repo, ['diff', '-U0', '--no-renames', pr.base, pr.head]).split('\n')) {
    if (line.startsWith('+++ ')) { file = line.startsWith('+++ b/') ? line.slice(6) : null; if (file) out.set(file, new Set()); continue; }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m || !file) continue;
    for (let l = Number(m[1]); l < Number(m[1]) + (m[2] === undefined ? 1 : Number(m[2])); l++) /** @type {Set<number>} */ (out.get(file)).add(l);
  }
  return out;
}

/**
 * Whether a `base → head` header pair differs in what a caller sees. C-D6 gives no kind to the
 * `async` keyword (`async-changed` follows the return type) nor to a constructor's `: this(…)` /
 * `: base(…)` initializer (part of the body for a caller), so a header that differs only there
 * is listed apart, not as unclassified.
 * @param {string} pair
 */
function callerVisibleHeader(pair) {
  const norm = (/** @type {string} */ h) => h.replace(/\)\s*:\s*(?:this|base)\s*\([\s\S]*$/, ')').replace(/\basync\s+/g, '').replace(/\s+/g, ' ').trim();
  const [base, head] = pair.split(' → ');
  return head === undefined || norm(base) !== norm(head);
}

/**
 * One PR's scores. `result`: the editor path's analysis at the head (checked out); `o` the
 * semantic oracle at the head; `rows` oracle (a)'s rows.
 * @param {string} repo @param {any} pr @param {any} result @param {any} o @param {any[]} rows
 */
function scoreEditorPr(repo, pr, result, o, rows) {
  const { classifyChangeVerdict, toneOf } = require('../../src/views/changes/tree-row-models');
  const S = semanticIndexOf(o);
  const rel = (/** @type {string} */ abs) => path.relative(repo, abs).split(path.sep).join('/');
  /** @type {Map<string, string>} */
  const texts = new Map();
  const textOf = (/** @type {string} */ f) => { if (!texts.has(f)) { try { texts.set(f, fs.readFileSync(path.join(repo, f), 'utf8')); } catch { texts.set(f, ''); } } return /** @type {string} */ (texts.get(f)); };
  const lineAt = (/** @type {string} */ f, /** @type {number} */ pos) => textOf(f).slice(0, pos).split('\n').length;
  const where = (/** @type {string} */ f, /** @type {number} */ pos) => { const t = textOf(f); return `${f}:${lineAt(f, pos)}: ${t.slice(t.lastIndexOf('\n', pos - 1) + 1, t.indexOf('\n', pos)).trim().slice(0, 100)}`; };
  // The lines of the call at `pos`, to its closing parenthesis (strings skipped).
  const callLines = (/** @type {string} */ f, /** @type {number} */ pos) => {
    const t = textOf(f);
    let i = t.indexOf('(', pos);
    let depth = 0;
    for (; i >= 0 && i < t.length; i++) {
      const ch = t[i];
      if (ch === '"' || ch === "'") { for (i++; i < t.length && t[i] !== ch; i++) if (t[i] === '\\') i++; continue; }
      if (ch === '(') depth++;
      if (ch === ')' && --depth === 0) break;
    }
    const first = lineAt(f, pos);
    const last = i > 0 ? lineAt(f, i) : first;
    return Array.from({ length: last - first + 1 }, (_, k) => first + k);
  };
  /** @type {Map<string, any[]>} */
  const edgesByFile = new Map();
  for (const e of o.edges) { if (!edgesByFile.has(e.file)) edgesByFile.set(e.file, []); /** @type {any[]} */ (edgesByFile.get(e.file)).push(e); }
  const slnDirs = slnProjectDirs(repo, pr.entry);
  const inSln = (/** @type {string} */ f) => slnDirs.some((d) => d === '.' || f.startsWith(`${d}/`));
  const touched = touchedLines(repo, pr);
  const cs = (/** @type {any} */ x) => /\.cs$/.test(x.relPath) && !isTestPath(x.relPath);
  const changed = result.allChanged.filter(cs);
  // Changed members against oracle (a).
  const ours = [
    ...changed.map((/** @type {any} */ c) => ({ id: `${c.relPath}#${c.key}|${c.added ? 'added' : 'changed'}`, c })),
    ...(result.deleted || []).filter(cs).map((/** @type {any} */ d) => ({ id: `${d.relPath}#${d.key}|removed`, c: d })),
  ];
  const oracleById = new Map(rows.map((r) => [r.id, r]));
  const ourIds = new Set(ours.map((r) => r.id));
  const P = {
    rows: { ours: ours.length, oracle: rows.length, tp: ours.filter((r) => oracleById.has(r.id)).length, extra: ours.filter((r) => !oracleById.has(r.id)).map((r) => r.id), missed: rows.filter((r) => !ourIds.has(r.id)).map((r) => r.id) },
    headers: /** @type {string[]} */ ([]), unclassified: /** @type {string[]} */ ([]), headerTextOnly: /** @type {string[]} */ ([]),
    tp: 0, exact: 0, fp: /** @type {string[]} */ ([]), sameArity: 0, may: 0, fn: 0, fnIncomplete: 0, fnOnIncomplete: /** @type {string[]} */ ([]), missesOnComplete: /** @type {string[]} */ ([]), outside: /** @type {string[]} */ ([]),
    labelledSites: 0, labelledWrong: /** @type {string[]} */ ([]), unlabelledMay: /** @type {string[]} */ ([]), byImpls: /** @type {Record<string, { sites: number, may: number }>} */ ({}),
    otherPart: /** @type {string[]} */ ([]), props: { sites: 0, hits: 0 }, notComputed: /** @type {string[]} */ ([]), removed: /** @type {string[]} */ ([]),
    fine: /** @type {string[]} */ ([]), unreadable: 0, outsideRepo: 0, states: /** @type {Record<string, number>} */ ({}), detail: /** @type {string[]} */ ([]),
  };
  for (const r of rows) if (r.id.endsWith('|removed')) P.removed.push(`${r.id} (editor: ${ourIds.has(r.id) ? 'a deleted row, callers not searched' : 'NOT LISTED'})`);
  const METHOD_KINDS = new Set(['method', 'constructor', 'static-constructor', 'primary-constructor']);
  for (const c of changed) {
    const id = `${c.relPath}#${c.key}|${c.added ? 'added' : 'changed'}`;
    const orow = oracleById.get(id);
    const kinds = (c.kinds || []).map((/** @type {any} */ k) => k.id);
    if (orow && orow.header) {
      P.headers.push(`${id} [${kinds}] ${orow.header}`);
      const bodyOnly = !kinds.some((/** @type {string} */ k) => k !== 'body');
      if (kinds.some((/** @type {string} */ k) => /unknown/.test(k))) P.unclassified.push(`${id} [${kinds}] ${orow.header}`);
      else if (bodyOnly && callerVisibleHeader(orow.header)) P.unclassified.push(`${id} [${kinds}] ${orow.header}`);
      else if (bodyOnly) P.headerTextOnly.push(`${id} [${kinds}] ${orow.header}`);
    }
    P.states[c.callerState] = (P.states[c.callerState] || 0) + 1;
    const reason = c.callersComplete ? '' : String(c.callersIncompleteReason || '');
    P.unreadable += Number((/callers in (\d+) document\(s\) that are not files on disk/.exec(reason) || [])[1] || 0);
    P.outsideRepo += Number((/(\d+) caller\(s\) in files outside the repository/.exec(reason) || [])[1] || 0);
    const kind = orow ? orow.kind : null;
    const isProp = kind === 'property' || kind === 'indexer';
    if (!METHOD_KINDS.has(kind) && !isProp) { if ((c.callers || []).length) P.notComputed.push(`${id} (${kind || 'no oracle row'}): ${c.callers.length} caller(s)`); continue; }
    // The oracle at the head binds calls to the head's key; a J-D3-paired row keeps the base's.
    const headKey = orow && orow.headKey ? orow.headKey : c.key;
    const tk = `${c.relPath}|${headKey}`;
    const sameArityAnswer = /several overloads with the same number of arguments/.test(reason);
    const matched = new Set();
    let rowTp = 0;
    for (const caller of c.callers || []) {
      const file = rel(caller.file);
      if (isTestPath(file)) continue;
      let mayHere = 0;
      const sites = caller.callSites || [];
      for (const s of sites) {
        const over = (edgesByFile.get(file) || []).filter((e) => e.start < s.end && s.start < e.end && (isProp ? /^property-/.test(e.kind) : CALL_SITE_KINDS.has(e.kind)));
        if (isProp) { P.props.sites++; if (over.some((e) => `${e.targetFile}|${e.target}` === tk)) P.props.hits++; continue; }
        const hit = over.find((e) => `${e.targetFile}|${e.target}` === tk);
        if (hit) { P.tp++; rowTp++; if (hit.start === s.start) P.exact++; matched.add(`${hit.file}|${hit.start}`); continue; }
        const es = over.filter((e) => e.via && (S.implsOf.get(`${e.targetFile}|${e.target}`) || new Set()).has(tk));
        if (es.length) {
          P.may++; mayHere++;
          const b = implsBucket(es);
          P.byImpls[b] = P.byImpls[b] || { sites: 0, may: 0 };
          P.byImpls[b].sites++; P.byImpls[b].may++;
          continue;
        }
        if (over.some((e) => e.target === headKey)) { P.otherPart.push(`#${pr.number} ${id} <- ${where(file, s.start)} [the oracle's target is ${over.find((e) => e.target === headKey).targetFile}]`); continue; }
        const name = String(c.key).replace(/[(<#].*$/s, '');
        if (sameArityAnswer && over.some((e) => String(e.target).replace(/[(<#].*$/s, '') === name)) { P.sameArity++; continue; }
        const bound = over.length ? `the oracle bound it to ${over.map((e) => `${e.targetFile}#${e.target} (${e.kind}${e.via ? `, via ${e.via}` : ''})`).join('; ')}` : 'the oracle bound nothing here';
        P.fp.push(`#${pr.number} ${id} <- ${where(file, s.start)}${caller.via ? ' [labelled]' : ''} [${bound}; answer ${reason ? 'incomplete' : 'COMPLETE'}]`);
      }
      if (isProp || !sites.length) continue;
      if (caller.via) {
        P.labelledSites += sites.length;
        if (mayHere < sites.length) P.labelledWrong.push(`#${pr.number} ${id} <- ${caller.label} [${caller.text}] ${mayHere}/${sites.length} sites may-call`);
      } else if (mayHere === sites.length) P.unlabelledMay.push(`#${pr.number} ${id} <- ${caller.label}: all ${sites.length} site(s) may-call, row not labelled`);
    }
    if (isProp) continue;
    const theirs = (S.directByTarget.get(tk) || []);
    for (const e of theirs) {
      if (matched.has(`${e.file}|${e.start}`)) continue;
      P.fn++;
      const line = `#${pr.number} ${id} <- ${where(e.file, e.start)} (${e.kind})`;
      if (!inSln(e.file)) P.outside.push(`${line} [a project the .sln does not name]`);
      else if (!reason) P.missesOnComplete.push(line);
      else { P.fnIncomplete++; P.fnOnIncomplete.push(`${line} [answer incomplete: ${reason.slice(0, 80)}]`); }
    }
    const notUpdated = theirs.filter((e) => !callLines(e.file, e.start).some((l) => (touched.get(e.file) || new Set()).has(l)));
    const verdict = classifyChangeVerdict(c);
    const fine = toneOf(verdict) === null;
    const risky = kinds.some((/** @type {string} */ k) => k !== 'body');
    if (risky && fine && notUpdated.length) P.fine.push(`#${pr.number} ${id} [${kinds}] "${verdict.text}"; ${notUpdated.slice(0, 3).map((e) => where(e.file, e.start)).join('; ')}`);
    P.detail.push(JSON.stringify({ id, kind, state: c.callerState, complete: c.callersComplete, callers: (c.callers || []).length, labelled: (c.callers || []).filter((/** @type {any} */ x) => x.via).length, tp: rowTp, oracle: theirs.length, risky, fine, notUpdated: notUpdated.length, reason: reason.slice(0, 80) }));
  }
  return P;
}

/** @param {string} repo @param {any[]} corpus @param {string} tools @param {string} cacheName */
async function editorMode(repo, corpus, tools, cacheName) {
  const { createRoslynServices } = require('./roslyn-services');
  const { languageServicesOver, createHierarchyResolver } = require('./harness-languages');
  const { analyze } = require('../../src/engine/analyze');
  const registry = require('../../src/languages');
  const { createCsharpProvider } = require('../../src/languages/csharp/provider');
  const { recheckSessionIndexes, disposeSessionIndexes } = require('../../src/languages/csharp/editor-extras');
  const t0 = Date.now();
  cleanCheck(repo);
  const pin = gitNL(repo, ['rev-parse', 'HEAD']).trim();
  for (const pr of corpus) if (!gitNL(repo, ['ls-tree', '--name-only', pr.head, '--', pr.entry]).trim()) throw new Error(`#${pr.number}: no ${pr.entry} at ${pr.head}`);
  const rowsBy = oracleRowsOf(repo, corpus, tools, cacheName);
  const csharp = createCsharpProvider({ load: async () => ({ ok: true }) });
  const restoreLangs = registry.useLanguagesForTest(registry.registeredLanguages().map((l) => (l.id === 'csharp' ? csharp : l)));
  /** @type {any} */
  let current = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    if (current) await current.close().catch((/** @type {any} */ e) => console.error(`closing roslyn: ${e.message}`));
    current = null;
    disposeSessionIndexes();
    restoreLangs();
    try { checkout(repo, pin); cleanCheck(repo); console.log(`back at ${pin.slice(0, 12)}, clean`); } catch (e) { console.error(`returning to ${pin}: ${/** @type {any} */ (e).message}`); }
  };
  const killTimer = setTimeout(() => { console.error('overall deadline (15 min) hit: closing Roslyn'); process.exitCode = 1; cleanup().then(() => process.exit(1)); }, C7_RUN_DEADLINE_MS);
  const onSigint = () => { console.error('SIGINT: closing Roslyn'); cleanup().then(() => process.exit(130)); };
  process.on('SIGINT', onSigint);
  const T = { rows: { ours: 0, oracle: 0, tp: 0 }, extra: /** @type {string[]} */ ([]), missed: /** @type {string[]} */ ([]), headers: /** @type {string[]} */ ([]), unclassified: /** @type {string[]} */ ([]), headerTextOnly: /** @type {string[]} */ ([]),
    tp: 0, exact: 0, fp: /** @type {string[]} */ ([]), sameArity: 0, may: 0, fn: 0, fnIncomplete: 0, fnOnIncomplete: /** @type {string[]} */ ([]), missesOnComplete: /** @type {string[]} */ ([]), outside: /** @type {string[]} */ ([]),
    labelledSites: 0, labelledWrong: /** @type {string[]} */ ([]), unlabelledMay: /** @type {string[]} */ ([]), byImpls: /** @type {Record<string, { sites: number, may: number }>} */ ({}),
    otherPart: /** @type {string[]} */ ([]), props: { sites: 0, hits: 0 }, notComputed: /** @type {string[]} */ ([]), removed: /** @type {string[]} */ ([]), fine: /** @type {string[]} */ ([]),
    unreadable: 0, outsideRepo: 0, failedPrs: /** @type {string[]} */ ([]), timing: /** @type {string[]} */ ([]) };
  try {
    for (const pr of corpus) {
      checkout(repo, pr.head);
      const restored = await restoreIfNeeded(repo, pr, tools);
      const o = JSON.parse(fs.readFileSync(semanticCacheFor(tools, repo, pr.head), 'utf8'));
      const stats = { queries: 0, failures: /** @type {string[]} */ ([]), firstPrepareMs: -1, firstIncomingMs: -1, firstIncomingAfterLoadMs: -1 };
      /** @type {string[]} */
      const traces = [];
      /** @type {any} */
      let timer = null;
      try {
        const run = (async () => {
          const server = createRoslynServices({ repo, solution: pr.entry, tools });
          current = server;
          const started = await server.start();
          const loadedAt = Date.now();
          recheckSessionIndexes();
          const base = languageServicesOver(/** @type {any} */ (server), { repoRoot: repo });
          /** @type {any} */
          const services = {
            ...base,
            async prepareCallHierarchy(/** @type {any[]} */ ...a) {
              const q0 = Date.now();
              const out = await /** @type {any} */ (base).prepareCallHierarchy(...a);
              if (stats.firstPrepareMs < 0) stats.firstPrepareMs = Date.now() - q0;
              return out;
            },
            async incomingCalls(/** @type {any} */ item) {
              stats.queries++;
              const q0 = Date.now();
              try {
                const out = await base.incomingCalls(item);
                if (stats.firstIncomingMs < 0) { stats.firstIncomingMs = Date.now() - q0; stats.firstIncomingAfterLoadMs = q0 - loadedAt; }
                return out;
              } catch (e) { stats.failures.push(String(/** @type {any} */ (e).message).slice(0, 120)); throw e; }
            },
          };
          const p0 = Date.now();
          const result = await analyze(repo, {
            mode: 'pr', base: pr.base, allowLocalBase: true, skipForest: true, deferTestReach: true, depth: 1,
            ...(process.env.C7_CONCURRENCY ? { concurrency: Number(process.env.C7_CONCURRENCY) } : {}),
            languageServices: services,
            makeResolver: ({ language }) => createHierarchyResolver(services, {
              extras: language === 'csharp' && csharp.editorCallers
                ? csharp.editorCallers({ ts: null, services, repoRoot: repo, trace: (m) => traces.push(m), filterInherited: false, onWarmupRetry: () => {} })
                : null,
            }),
          });
          const pipelineMs = Date.now() - p0;
          const restoreInLoad = server.events.filter((e) => /restore/i.test(`${e.method} ${e.detail}`)).map((e) => `${e.method} ${e.detail}`.slice(0, 100));
          const requests = [...new Set(server.serverRequests.map((r) => r.method))];
          await server.close();
          current = null;
          return { started, result, pipelineMs, restoreInLoad, requests };
        })();
        const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`per-PR deadline ${C7_PR_DEADLINE_MS / 1000} s`)), C7_PR_DEADLINE_MS); });
        const r = /** @type {any} */ (await Promise.race([run, deadline]));
        const P = scoreEditorPr(repo, pr, r.result, o, rowsBy.get(pr.number) || []);
        T.rows.ours += P.rows.ours; T.rows.oracle += P.rows.oracle; T.rows.tp += P.rows.tp;
        T.extra.push(...P.rows.extra.map((x) => `#${pr.number} ${x}`)); T.missed.push(...P.rows.missed.map((x) => `#${pr.number} ${x}`));
        T.headers.push(...P.headers.map((x) => `#${pr.number} ${x}`)); T.unclassified.push(...P.unclassified.map((x) => `#${pr.number} ${x}`)); T.headerTextOnly.push(...P.headerTextOnly.map((x) => `#${pr.number} ${x}`));
        T.tp += P.tp; T.exact += P.exact; T.fp.push(...P.fp); T.sameArity += P.sameArity; T.may += P.may; T.fn += P.fn; T.fnIncomplete += P.fnIncomplete; T.fnOnIncomplete.push(...P.fnOnIncomplete);
        T.missesOnComplete.push(...P.missesOnComplete); T.outside.push(...P.outside); T.labelledSites += P.labelledSites; T.labelledWrong.push(...P.labelledWrong); T.unlabelledMay.push(...P.unlabelledMay);
        for (const [b, v] of Object.entries(P.byImpls)) { T.byImpls[b] = T.byImpls[b] || { sites: 0, may: 0 }; T.byImpls[b].sites += v.sites; T.byImpls[b].may += v.may; }
        T.otherPart.push(...P.otherPart); T.props.sites += P.props.sites; T.props.hits += P.props.hits; T.notComputed.push(...P.notComputed.map((x) => `#${pr.number} ${x}`)); T.removed.push(...P.removed.map((x) => `#${pr.number} ${x}`));
        T.fine.push(...P.fine); T.unreadable += P.unreadable; T.outsideRepo += P.outsideRepo;
        const indexMs = traces.map((t) => /syntax index for dispatch (built|kept[^)]*\)) in (\d+)ms/.exec(t)).filter(Boolean).map((m) => `${/** @type {any} */ (m)[1] === 'built' ? '' : 'kept '}${/** @type {any} */ (m)[2]}ms`);
        const row = `#${pr.number} ${pr.buildState} restore ${restored ? secs(restored.ms) : '-'} | load ${secs(r.started.loadedMs)} | index ${indexMs.join(',') || 'none'} | 1st prepare ${stats.firstPrepareMs}ms, 1st incomingCalls ${stats.firstIncomingMs}ms (${secs(stats.firstIncomingAfterLoadMs)} after the load) | pipeline ${secs(r.pipelineMs)} | queries ${stats.queries}, failed ${stats.failures.length} | rows ${P.rows.tp}/${P.rows.ours} ours, ${P.rows.oracle} oracle | sites TP ${P.tp} (exact start ${P.exact}) may ${P.may} FP ${P.fp.length} same-arity ${P.sameArity} FN ${P.fn} | states ${JSON.stringify(P.states)}`;
        T.timing.push(row);
        console.log(row);
        console.log(`  index builds: ${indexMs.length}; server requests: ${r.requests.join(', ') || 'none'}; restore during the load: ${r.restoreInLoad.length ? r.restoreInLoad.join(' | ') : 'none'}`);
        for (const f of stats.failures) console.log(`  failure: ${f}`);
        for (const w of r.result.warnings || []) console.log(`  warning: ${String(w).slice(0, 200)}`);
        if (process.env.C7_ROWS) for (const d of P.detail) console.log(`    ${d}`);
      } catch (e) {
        T.failedPrs.push(`#${pr.number}: ${/** @type {any} */ (e).message}`);
        console.log(`#${pr.number} FAILED: ${/** @type {any} */ (e).message}`);
      } finally {
        clearTimeout(timer);
        if (current) { await current.close().catch(() => {}); current = null; }
      }
    }
  } finally {
    clearTimeout(killTimer);
    process.removeListener('SIGINT', onSigint);
    await cleanup();
  }
  const list = (/** @type {string} */ title, /** @type {string[]} */ xs) => { console.log(`${title}: ${xs.length}`); for (const x of xs.slice(0, 60)) console.log(`  ${x}`); };
  const direct = T.tp + T.fp.length;
  console.log(`\nchanged members: ${T.rows.ours} ours / ${T.rows.oracle} oracle, precision ${pct(T.rows.tp, T.rows.ours)}, recall ${pct(T.rows.tp, T.rows.oracle)}`);
  console.log(`header changes ${T.headers.length}, unclassified ${T.unclassified.length}`);
  console.log(`call sites: TP ${T.tp} (exact start ${T.exact}), may-call ${T.may}, FP ${T.fp.length}, same-arity ${T.sameArity}; direct precision ${pct(T.tp, direct)} after same-arity exclusions; FN ${T.fn} (${T.fnIncomplete} on incomplete answers, ${T.missesOnComplete.length} on complete, ${T.outside.length} outside the .sln); recall ${pct(T.tp, T.tp + T.fn)}`);
  console.log(`labelled sites ${T.labelledSites}, by the oracle's implementation count ${JSON.stringify(T.byImpls)}; property/indexer sites ${T.props.hits}/${T.props.sites} property edges; unreadable callers ${T.unreadable}, outside the repository ${T.outsideRepo}`);
  list('timing', T.timing);
  list('failed PRs', T.failedPrs);
  list('changed rows extra (ours, not oracle (a)\'s)', T.extra);
  list('changed rows missed', T.missed);
  list('header changes (for a hand check)', T.headers);
  list('header changes not classified (must be 0)', T.unclassified);
  list('header text changes with no caller-visible kind (async keyword, constructor initializer; C-D6)', T.headerTextOnly);
  list('false positives (direct; must be 0)', T.fp);
  list('misses on an incomplete answer', T.fnOnIncomplete);
  list('misses on a complete answer (must be 0)', T.missesOnComplete);
  list('misses in a project the .sln does not name (apart)', T.outside);
  list('labelled rows with a site that is not a may-call (must be 0)', T.labelledWrong);
  list('unlabelled rows whose sites are all may-calls', T.unlabelledMay);
  list('sites bound to another part or the original definition (not scored)', T.otherPart);
  list('removed members (only their row is verified)', T.removed);
  list('members whose callers are not computed (operators, conversions, others)', T.notComputed);
  list('shown as fine with a caller the PR did not update (must be 0)', T.fine);
  console.log(`wall ${secs(Date.now() - t0)}`);
  return !T.failedPrs.length && !T.extra.length && T.rows.tp >= 0.98 * T.rows.oracle && !T.unclassified.length && !T.missesOnComplete.length
    && !T.labelledWrong.length && !T.fine.length && !T.fp.length;
}

function main() {
  const args = process.argv.slice(2);
  const opt = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const repo = opt('--repo');
  const commit = opt('--commit') || 'HEAD';
  const tools = opt('--tools') || scratchpadPath('csharp-tools');
  if (args.includes('--fixture-keys')) {
    const t0 = Date.now();
    const ok = fixtureKeys(tools, args.includes('--write'));
    console.log(`wall time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (repo && fs.existsSync(repo) && (args.includes('--prepare') || args.includes('--editor'))) {
    const abs = path.resolve(repo);
    const only = String(opt('--prs') || '').split(',').filter(Boolean).map(Number);
    const corpus = readCorpus(opt('--corpus') || scratchpadPath('corpora', 'csharp-verify-corpus.json'), only);
    const cacheName = opt('--cache-name') || path.basename(abs).replace(/-verify$/, '');
    const run = args.includes('--prepare') ? prepareMode(abs, corpus, tools, cacheName, args.includes('--fetch')) : editorMode(abs, corpus, tools, cacheName);
    run.then((ok) => { process.exitCode = ok ? 0 : 1; }, (e) => { console.error(e); process.exitCode = 1; });
    return;
  }
  if (!repo || !fs.existsSync(repo) || !['--syntactic', '--oracle-only', '--signatures', '--kinds'].some((a) => args.includes(a))) {
    console.error('usage: node test/lsp-harness/csharp-verify.js --syntactic --repo <clone> --commit <sha> --outline <module> [--prs <n,n,…>] [--tools <dir>]');
    console.error('       node test/lsp-harness/csharp-verify.js --syntactic --callers [--preview] --repo <clone> --commit <sha> [--oracle <semantic json>]');
    console.error('       node test/lsp-harness/csharp-verify.js --oracle-only --repo <clone> --commit <sha>');
    console.error('       node test/lsp-harness/csharp-verify.js --signatures [--all-kinds] --repo <clone> --commit <sha>');
    console.error('       node test/lsp-harness/csharp-verify.js --kinds --repo <clone> --commit <sha> --prs <n,n,…>');
    console.error('       node test/lsp-harness/csharp-verify.js --fixture-keys [--write]');
    console.error('       node test/lsp-harness/csharp-verify.js --prepare [--fetch] | --editor --repo <dedicated clone> [--prs <n,n,…>] [--corpus <json>] [--cache-name <name>]');
    process.exit(2);
  }
  const t0 = Date.now();
  if (args.includes('--syntactic') && args.includes('--callers')) {
    const oracleFile = opt('--oracle') || semanticCacheFor(tools, repo, commit);
    // `--both`: the CLI check, then the preview check, in one process (one read of the tree).
    let ok = args.includes('--both') ? callersCheck(repo, commit, oracleFile, false) : true;
    if (args.includes('--both')) console.log('');
    ok = callersCheck(repo, commit, oracleFile, args.includes('--preview') || args.includes('--both')) && ok;
    console.log(`wall time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (args.includes('--signatures')) {
    const ok = signatures(repo, commit, tools, args.includes('--all-kinds'));
    console.log(`wall time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  if (args.includes('--kinds')) {
    headerKinds(repo, commit, String(opt('--prs') || '').split(',').filter(Boolean).map(Number), tools);
    console.log(`wall time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return;
  }
  if (args.includes('--oracle-only')) {
    const o = oracle({ repo, tools, what: commit });
    /** @type {Record<string, number>} */
    const kinds = Object.create(null);
    for (const f of o.files) for (const m of f.members) kinds[m.kind] = (kinds[m.kind] || 0) + 1;
    console.log(`oracle: ${o.files.length} files, ${o.cached ? 'cached' : 'computed'} in ${(o.ms / 1000).toFixed(1)} s; members by kind ${JSON.stringify(kinds)}`);
    console.log(`files with parse errors ${o.files.filter((f) => f.diagnostics).length}, top-level statements ${o.files.filter((f) => f.topLevelStatements).length}, #if ${o.files.filter((f) => f.hasIf).length}`);
    return;
  }
  const outlinePath = opt('--outline');
  if (!outlinePath) { console.error('--outline <module> is required with --syntactic'); process.exit(2); }
  const { outlineOf } = require(path.resolve(outlinePath));
  let pass = wholeCommit(repo, commit, outlineOf, tools);
  const prs = opt('--prs');
  if (prs) pass = prMode(repo, commit, prs.split(',').map(Number), outlineOf, tools) && pass;
  console.log(`wall time ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exitCode = pass ? 0 : 1;
}

main();
