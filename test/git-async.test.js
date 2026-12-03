'use strict';
// The asynchronous git reads (`git.async`, `changedFilesAsync`, `allHunksAsync`,
// `rangesForAsync`) answer exactly as the synchronous ones they replace on the extension
// host's thread, including a rename, a deletion, a dirty tree and a missing object.

const { createLocalHarness } = require('./local-repo');
const { rangesFor, rangesForAsync } = require('../src/engine/analyze');
const { makeGit } = require('../src/engine/git');
const { changedFiles, changedFilesAsync, allHunks, allHunksAsync } = require('../src/engine/diff');

const h = createLocalHarness();
const { run, write, mkRepo, commit, headOf, check, finish } = h;
const J = JSON.stringify;
const asObject = (m) => (m instanceof Map ? Object.fromEntries([...m].map(([k, v]) => [k, Buffer.isBuffer(v) ? v.toString('utf8') : v])) : m);
const same = (name, a, b) => check(name, J(asObject(a)) === J(asObject(b)), `sync ${J(asObject(a))} async ${J(asObject(b))}`);

(async () => {
  console.log('▸ git.async matches the synchronous reads');
  {
    const lines = (n, v) => Array.from({ length: n }, (_, i) => `line ${i} ${i === 3 ? v : ''}`).join('\n') + '\n';
    const repo = mkRepo({ 'src/a.ts': lines(8, 1), 'src/old name.ts': lines(10, 1), 'src/gone.ts': 'x\n', 'src/ü.ts': 'u\n' }, { ts: false });
    const base = headOf(repo);
    run(repo, ['checkout', '-q', '-b', 'feature']);
    run(repo, ['mv', 'src/old name.ts', 'src/new name.ts']);
    write(repo, { 'src/a.ts': lines(8, 2), 'src/new name.ts': lines(10, 2), 'src/gone.ts': null, 'src/added.ts': 'n\n', 'src/ü.ts': 'v\n' });
    const head = commit(repo);
    write(repo, { 'src/a.ts': lines(8, 3), 'src/untracked.ts': 'u\n' });
    const git = makeGit(repo);
    const paths = ['src/a.ts', 'src/old name.ts', 'src/gone.ts', 'src/ü.ts', 'src/missing.ts', 'src/a.ts'];

    same('revParse', git.revParse('HEAD'), await git.async.revParse('HEAD'));
    same('revParse of a missing ref is null', git.revParse('no-such-ref'), await git.async.revParse('no-such-ref'));
    same('mergeBase', git.mergeBase(base, head), await git.async.mergeBase(base, head));
    same('isShallow', git.isShallow(), await git.async.isShallow());
    same('currentBranch', git.currentBranch(), await git.async.currentBranch());
    check('currentBranch names the branch', (await git.async.currentBranch()) === 'feature');
    same('worktreeStatus (dirty and untracked files)', git.worktreeStatus(), await git.async.worktreeStatus());
    same('showMany (missing and repeated paths)', git.showMany(base, paths), await git.async.showMany(base, paths));
    same('blobIds (missing and repeated paths)', git.blobIds(base, paths), await git.async.blobIds(base, paths));
    same('raw', git.raw(['log', '--format=%H', '-1']), await git.async.raw(['log', '--format=%H', '-1']));
    check('tryRaw of a failing command is null', (await git.async.tryRaw(['show', 'no-such-ref:x'])) == null);
    let message = '';
    try { await git.async.raw(['show', 'no-such-ref:x']); } catch (e) { message = e.message; }
    check('raw of a failing command rejects with git\'s message', /no-such-ref|invalid object|does not exist|unknown revision/i.test(message), message);

    for (const rev of [head, null]) {
      const label = rev ? 'commit' : 'worktree';
      const files = changedFiles(git, base, rev);
      same(`changedFiles (${label}, rename and deletion)`, files, await changedFilesAsync(git, base, rev));
      const specs = files.map((f) => f.path || f);
      const del1 = {}; const ch1 = {}; const del2 = {}; const ch2 = {};
      same(`allHunks (${label})`, allHunks(git, base, rev, specs, del1, ch1), await allHunksAsync(git, base, rev, specs, del2, ch2));
      same(`allHunks deletions (${label})`, del1, del2);
      same(`allHunks changes (${label})`, ch1, ch2);
      // Batches of one file each, so the batching itself is compared too.
      same(`rangesFor in batches (${label})`, rangesFor(git, base, rev, files, { maxChars: 1 }), await rangesForAsync(git, base, rev, files, { maxChars: 1 }));
    }
  }
  finish();
})().catch((e) => { console.error(e); process.exit(1); });
