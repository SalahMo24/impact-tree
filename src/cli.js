#!/usr/bin/env node
'use strict';
const path = require('path');
const { analyze, MODES, modeLabel } = require('./engine/analyze');
const { buildCards } = require('./engine/cards');
const { blastText } = require('./cli/cli-format');
const { CALLER_CODES } = require('./engine/reason-codes');
/** Whether a change's caller search carries a reason code. @param {any} c @param {string} code */
const hasCode = (c, code) => (c.callersIncompleteCodes || []).includes(code);
// Not computed, and not within a syntax-only search (whose scope note leads the reason).
/** @param {any} c */
const notComputed = (c) => hasCode(c, CALLER_CODES.NOT_COMPUTED) && !hasCode(c, CALLER_CODES.SYNTAX_ONLY);

const argv = process.argv.slice(2);
// `mcp` is its own mode with its own arguments and help: the server for AI agents.
if (argv[0] === 'mcp') {
  require('./mcp/server').runCli(argv.slice(1)).catch((e) => { console.error(`✖ ${e && e.message}`); process.exit(1); });
  return;
}
const arg = (n, d) => { const i = argv.indexOf(`--${n}`); return i === -1 ? d : argv[i + 1]; };
const flag = (n) => argv.includes(`--${n}`);
// One source for the defaults, so the help text cannot drift from what runs.
const DEFAULTS = { depth: 2, treeDepth: 2 };
if (flag('help')) {
  console.log(`impact-tree — inverted call-graph review\n\nUsage: node src/cli.js [options]\n
  --repo <path>        repo root (default: cwd)
  --mode <m>           ${Object.keys(MODES).join(' | ')}   (default: pr = Branch vs base)
${Object.entries(MODES).map(([k, v]) => `                         ${k.padEnd(11)} ${v.label}: ${v.desc}`).join('\n')}
  --base <ref>         base branch for pr/branch modes (default: the remote's default branch, origin/HEAD; resolved to <remote>/<ref>)
  --remote <name>      git remote the base branch lives on (default: origin)
  --checkpoint <sha>   base for checkpoint mode
  --fetch              git fetch the base before resolving
  --allow-local-base   permit a local base ref when <remote>/<ref> is missing (unsafe)
  --depth <n>          upward closure depth for blast radius / test reach (default ${DEFAULTS.depth})
  --roots <n>          roots that get a blast radius and a tree (default 6)
  --tree-depth <n>     rendered tree depth (default ${DEFAULTS.treeDepth})
  --json               emit JSON instead of text
  --impact             add impactPaths (entry points each changed function reaches) to --json
  --impact-deadline-ms <n>  deadline for all impact paths together (default 30000)
  --cards              add cards (clusters, sweeps, seams, hints between clusters) to --json; reads the repo's history

  mcp [options]        serve the PR's facts to an AI agent over stdio (MCP); needs Node 20+; see: node src/cli.js mcp --help`);
  process.exit(0);
}

const rankedRoots = Number(arg('roots', 6));
// A subfolder resolves to its repository's top folder: git's paths are relative to it.
const repoArg = path.resolve(arg('repo', process.cwd()));
const repo = require('./session/repo-root').gitToplevel(repoArg) || repoArg;
// wall-clock: log-only — the CLI's elapsed time, printed at the end
const t0 = Date.now();

(async () => {
let result;
try {
  result = await analyze(repo, {
    mode: arg('mode', 'pr'), base: arg('base', ''), remote: arg('remote', 'origin'), checkpoint: arg('checkpoint'),
    fetch: flag('fetch'), allowLocalBase: flag('allow-local-base'),
    depth: Number(arg('depth', DEFAULTS.depth)), treeDepth: Number(arg('tree-depth', DEFAULTS.treeDepth)),
    blastDepth: Number(arg('blast-depth', 1)), rankedRoots,
    maxChildren: Number(arg('max-children', 8)),
    ...(flag('impact') ? { impactPaths: arg('impact-deadline-ms') ? { deadlineMs: Number(arg('impact-deadline-ms')) } : true } : {}),
  });
} catch (e) {
  console.error(`\n✖ ${e.message}`);
  if (e.dirty) e.dirty.slice(0, 10).forEach((d) => console.error(`    ${d}`));
  process.exit(1);
}

if (flag('json')) {
  if (flag('cards')) result.cards = await buildCards(result, { repo, base: result.base.sha, head: 'HEAD' });
  console.log(JSON.stringify(result, (k, v) => (v instanceof Set ? [...v] : v), 2));
  // Not process.exit(): to a pipe, stdout is written asynchronously, and exiting cut the
  // JSON at the pipe's buffer (8 KiB).
  return;
}

const rel = (f) => path.relative(repo, f);
const H = (s) => { console.log(''); console.log('='.repeat(78)); console.log(s); console.log('='.repeat(78)); };

console.log(`impact-tree — ${modeLabel(result.mode)} (${result.modeDesc})`);
console.log(`base ${result.base.ref} @ ${String(result.base.sha).slice(0, 10)}   ${result.changedFileCount} changed src file(s)`);
result.warnings.forEach((w) => console.log(`⚠ ${w}`));

const missingNote = (f) => `more callers may be missing${f.callersIncompleteReason ? ` (${f.callersIncompleteReason})` : ''}`;

H('① RANKED FINDINGS');
if (!result.findings.length) console.log('  (none)');
for (const f of result.findings) {
  console.log('');
  console.log(`[${f.score}] ${f.label}   ${f.kinds.filter((k) => k.id !== 'body').map((k) => k.label).join(' + ')}`);
  console.log(`      ${rel(f.file)}:${f.startLine}   (${f.component})`);
  if (f.baseSig && f.baseSig !== f.headSig) {
    console.log(`      base: ${f.baseSig}`);
    console.log(`      head: ${f.headSig}`);
  }
  f.throwsAdded.forEach((t) => console.log(`      + throw ${t}`));
  const testsLeft = f.callers.filter((c) => c.test && c.callState !== 'updated-at-call').length;
  if (testsLeft) console.log(`      ? ${testsLeft} test(s) that call it NOT updated in this change`);
  if (f.stale.length) {
    console.log(`      🔴 ${f.stale.length} caller(s) NOT updated in this change:`);
    f.stale.slice(0, 8).forEach((s) => console.log(`         ⚠ ${s.label}   ${rel(s.file)}${s.via && s.text ? `   (${s.text})` : ''}`));
    if (f.stale.length > 8) console.log(`         +${f.stale.length - 8} more`);
    if (f.callersComplete === false) console.log(`      ? ${missingNote(f)}`);
  } else if (notComputed(f)) {
    console.log(`      ? callers ${f.callersIncompleteReason}`);
  } else if (f.callerState === 'unknown' && hasCode(f, CALLER_CODES.SYNTAX_ONLY)) {
    console.log(`      ? no caller found within the scope searched, and ${missingNote(f)}`);
  } else if (f.callersSearchFailed === true) {
    console.log(`      ? caller search failed: ${f.callersIncompleteReason || 'no reason given'}`);
  } else if (f.callerState === 'unknown') {
    console.log(`      ? callers unknown (referenced as a value, never called directly)`);
  } else if (f.callerState === 'none') {
    console.log(`      ∅ no callers found in the analysed projects`);
  } else if (f.callersComplete === false) {
    console.log(`      ? ${testsLeft ? '' : 'callers found so far are updated, but '}${missingNote(f)}`);
  } else if (!testsLeft) {
    console.log('      🟢 no callers left not updated');
  }
}

H('② INVERTED TREE');
for (const c of result.components) {
  for (const root of c.forest) {
    console.log('');
    console.log(`● ${root.label}   [${root.added ? 'ADDED' : 'CHANGED'}]  ${rel(root.file)}:${root.startLine}`);
    console.log(`  ${blastText(root, rankedRoots)} · score ${root.score}${root.testCount ? ` · 🧪 ${root.testCount}` : ''}${root.testState === 'uncovered' ? ' · ⚠ no test' : ''}${root.testState === 'unknown' ? ' · ? test reach unknown' : ''}`);
    const walk = (nodes, truncated, prefix) => {
      nodes.forEach((n, i) => {
        const last = i === nodes.length - 1 && !truncated;
        const branch = `${prefix}${last ? '└── ' : '├── '}`;
        if (n.cycle) { console.log(`${branch}↪ ${n.label}  (cycle)`); return; }
        console.log(`${branch}${n.changed ? '●' : '○'} ${n.label}${n.testCount ? `  🧪${n.testCount}` : ''}   ${rel(n.file)}`);
        walk(n.children, n.truncated, `${prefix}${last ? '    ' : '│   '}`);
      });
      if (truncated) console.log(`${prefix}└── +${truncated} more caller(s)`);
    };
    walk(root.children, root.truncated, '  ');
  }
}

H('③ DELETED');
result.deleted.length ? result.deleted.forEach((d) => console.log(`  ✕ ${d.label}   ${d.relPath}`)) : console.log('  (none)');

H('④ TEST REACHABILITY');
console.log(`  uncovered (no test within ${result.reachDepth} caller level(s)): ${result.untested.length}   unknown: ${result.testUnknown.length}   callers-unknown: ${result.unknownCallers.length}`);
result.untested.forEach((c) => console.log(`  ⚠ ${c.label}   ${rel(c.file)}:${c.startLine}`));
result.testUnknown.forEach((c) => console.log(`  ? ${c.label}   ${rel(c.file)}:${c.startLine}  (not proven untested: ${c.testReachIncompleteReason})`));
result.unknownCallers.forEach((c) => console.log(`  ? ${c.label}   ${rel(c.file)}:${c.startLine}  (${notComputed(c) ? `callers ${c.callersIncompleteReason}` : hasCode(c, CALLER_CODES.SYNTAX_ONLY) ? `callers unknown: ${c.callersIncompleteReason}` : 'value-passed, not called'})`));

// A file of a known language that was not analysed is not a file with no impact: say so.
const notAnalysedFiles = result.otherFiles.filter((f) => f.notAnalysed);
if (notAnalysedFiles.length) {
  H('⑤ NOT ANALYSED');
  console.log(`  ${notAnalysedFiles.length} changed file(s) were not analysed: nothing is known about their impact. Review them by hand.`);
  for (const f of notAnalysedFiles) console.log(`  ? ${f.path}   ${f.notAnalysed.language}: ${f.notAnalysed.reason}`);
}

H('SUMMARY');
for (const c of result.components) {
  console.log(`  ${c.component.padEnd(24)} ${String(c.changed.length).padStart(3)} changed  ${String(c.changed.filter((x) => x.kinds.some((k) => k.id !== 'body')).length).padStart(2)} findings  ${String(c.deleted.length).padStart(2)} deleted`);
}
for (const c of result.components) {
  const s = c.stats || {};
  // A unit whose callers are not computed (Go without gopls) searched nothing, so it has no counts.
  if (s.incomingCalls == null) { console.log(`  ${c.component.padEnd(24)} LS: no caller search`); continue; }
  console.log(`  ${c.component.padEnd(24)} LS: ${s.incomingCalls} incoming (${((s.incomingMs||0)/1000).toFixed(1)}s) · ${s.refCalls} findRefs (${((s.refMs||0)/1000).toFixed(1)}s) · ${s.cacheHits} cache hits`);
}
// wall-clock: log-only — the CLI's elapsed time
console.log(`  elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
})().catch((e) => { console.error(e); process.exit(1); });
