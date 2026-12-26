'use strict';
// Applying a suggestion while the file or the comment changes: a few milliseconds a golden scenario
// cannot hit on purpose. Everything else about review comments is one (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const baseStub = require('./vscode-stub');
const { createCommentsApi } = require('./extension-env');
const { createReviewComments, COMMANDS } = require('../src/diff-editor/review-comments');

const HEAD = 'a'.repeat(40);
const REPO = path.join(path.sep, 'repo');
const LINES = { 'src/a.ts': { left: [], right: [[1, 50]] } };
const TEXT = `${Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
const none = () => ({ dispose() {} });

/** A review of a checkout of #7 whose thread on lines 11-12 suggests `text`. */
const reviewWith = (text) => ({ kind: 'ready', target: { owner: 'o', name: 'r', number: 7, headOid: HEAD }, model: { threads: [{
  id: 'T_1', path: 'src/a.ts', side: 'RIGHT', line: 12, originalLine: 12, startLine: 11, isResolved: false, isOutdated: false, fileLevel: false, canResolve: true, canUnresolve: false, canReply: true,
  comments: [{ id: 'C_1', databaseId: 1, author: { login: 'bob', avatarUrl: null }, body: `\`\`\`suggestion\n${text}\n\`\`\``, createdAt: '2026-01-02T03:04:05Z', pending: false, mine: false, canEdit: false,
    url: 'https://x/1', commitOid: HEAD, originalCommitOid: HEAD, originalStartLine: 11, originalLine: 12 }] }], pendingReview: null } });

/** Applies the suggestion; `meanwhile` runs while the file is read at the commit. Answers what was warned and how many edits were made. */
async function applyWhile(meanwhile) {
  let state = reviewWith('NEW'), changed = () => {};
  const seen = { warnings: [], edits: 0 };
  const document = { uri: baseStub.Uri.file(path.join(REPO, 'src/a.ts')), lineCount: 51, isDirty: false, version: 1, getText: () => TEXT };
  const comments = createCommentsApi(), commands = new Map();
  const vscode = { ...baseStub, comments: comments.api, Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
    workspace: { textDocuments: [document], onDidOpenTextDocument: none, onDidCloseTextDocument: none, openTextDocument: async () => document, applyEdit: async () => { seen.edits++; return true; } },
    window: { onDidChangeActiveTextEditor: none, showWarningMessage: async (m) => { seen.warnings.push(m); }, showInformationMessage: async () => {}, showErrorMessage: async () => {}, showTextDocument: async () => {} },
    commands: { registerCommand: (name, fn) => { commands.set(name, fn); return none(); }, executeCommand: async () => {} } };
  const review = createReviewComments(vscode, {
    store: { getState: () => state, onDidChange: (l) => { changed = l; return none(); } }, repoRoot: () => REPO, readHead: async () => HEAD, contextEvents: [],
    getSession: () => ({ source: { kind: 'checkout', pr: { number: 7 }, sha: HEAD }, result: { mode: 'pr', base: { sha: 'c'.repeat(40) }, basePaths: {}, diffLines: LINES } }),
    readAtCommit: async () => { meanwhile({ document, publish(next) { state = next; changed({ paths: [] }); } }); return TEXT; },
  });
  await review.whenIdle();
  const [thread] = comments.threadsOn(comments.controllers[0], document.uri);
  await commands.get(COMMANDS.applySuggestion)(thread.comments[0]);
  review.dispose();
  return seen;
}

test('an apply re-checks after its waits: a document edited or a comment changed meanwhile is not edited', async () => {
  assert.deepEqual(await applyWhile(() => {}), { warnings: [], edits: 1 });
  assert.deepEqual(await applyWhile(({ document }) => { document.version++; }), { warnings: ['Impact Tree: src/a.ts changed while the suggestion was being applied; try again.'], edits: 0 });
  assert.deepEqual(await applyWhile(({ publish }) => publish(reviewWith('OTHER'))), { warnings: ['Impact Tree: the suggestion changed on GitHub while it was being applied; try again.'], edits: 0 });
});
