'use strict';
// Comments in the review diff, where golden scenarios do not reach: moving to another pull request,
// and changes while a suggestion is being applied. Everything else about it is a golden scenario (golden/pr-review/).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

const baseStub = require('./vscode-stub');
const { createCommentsApi } = require('./extension-env');
const { commentingContextOf } = require('../src/diff-editor/review-comments-model');
const { createReviewComments, COMMANDS } = require('../src/diff-editor/review-comments');
const { prQuery } = require('../src/diff-editor/pr-documents');

const HEAD = 'a'.repeat(40);
const BASE = 'c'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const REPO = path.join(os.tmpdir(), 'it-review-comments-repo');
const TARGET = Object.freeze({ owner: 'o', name: 'r', number: 7, headOid: HEAD });
const { Uri } = baseStub;

// ---- fixtures ---------------------------------------------------------------------------

// A pull request preview of #7 at HEAD whose diff of src/a.ts shows base lines 8-14 and
// head lines 10-17 and 40-46.
const DIFF = { 'src/a.ts': { left: [[8, 14]], right: [[10, 17], [40, 46]] }, 'src/b.ts': { left: [], right: [[1, 30]] } };
const previewResult = (over = {}) => ({ tierA: true, prNumber: 7, headSha: HEAD, base: { sha: BASE }, diffLines: DIFF, ...over });
const prSource = (headSha = HEAD) => ({ kind: 'pr', pr: { number: 7, headSha } });
const prDoc = (relPath, side, result = previewResult()) => Uri.from({ scheme: 'impacttree-pr', path: relPath,
  query: prQuery(result, side, { path: relPath, status: 'modified' }) });
// A checkout of #7 at HEAD whose base side of the renamed src/a.ts was src/old.ts.
const checkoutResult = (over = {}) => ({ mode: 'pr', base: { sha: BASE }, basePaths: { 'src/a.ts': 'src/old.ts' }, diffLines: DIFF, ...over });
const checkoutSource = (sha = HEAD) => ({ kind: 'checkout', pr: { number: 7 }, sha });
const fileDoc = (relPath) => Uri.file(path.join(REPO, relPath));

const comment = (id, over = {}) => ({ id: `C_${id}`, databaseId: id, author: { login: 'bob', avatarUrl: null }, body: `body ${id}`,
  createdAt: '2026-01-02T03:04:05Z', pending: false, mine: false, canEdit: false, url: `https://x/${id}`, commitOid: null, originalCommitOid: null, originalLine: null, originalStartLine: null, ...over });
const thread = (id, over = {}, comments = [comment(id)]) => ({ id: `T_${id}`, path: 'src/a.ts', side: 'RIGHT', line: 12,
  originalLine: 12, startLine: null, isResolved: false, isOutdated: false, fileLevel: false,
  canResolve: true, canUnresolve: false, canReply: true, comments, ...over });
const reviewModel = ({ threads = [], pending = null } = {}) => ({
  pr: { id: 'PR_7', number: 7, title: 't', body: '', url: '', state: 'OPEN', author: null, viewerDidAuthor: false,
    headRefOid: HEAD, baseRefOid: BASE, headRefName: 'f', baseRefName: 'main' },
  threads, pendingReview: pending, viewed: new Map(), timeline: [], overview: { kind: 'failed', error: new Error('not loaded in this test') }, incomplete: [],
});
const ready = (m) => ({ kind: 'ready', target: TARGET, model: m });

test('there is no context for a local review, another pull request, or a checkout whose HEAD moved', () => {
  const base = { target: TARGET, result: checkoutResult(), head: HEAD, repoRoot: REPO };
  assert.equal(commentingContextOf({ ...base, source: { kind: 'local' } }), null);
  assert.equal(commentingContextOf({ ...base, target: null, source: checkoutSource() }), null);
  assert.equal(commentingContextOf({ ...base, source: { kind: 'checkout', pr: { number: 8 }, sha: HEAD } }), null);
  assert.equal(commentingContextOf({ ...base, source: checkoutSource(OTHER_HEAD) }), null);
  assert.equal(commentingContextOf({ ...base, source: checkoutSource(), head: OTHER_HEAD }), null, 'the worktree is on another commit');
  assert.equal(commentingContextOf({ ...base, source: checkoutSource(), head: null }), null, 'HEAD could not be read');
  assert.equal(commentingContextOf({ ...base, source: prSource(OTHER_HEAD), result: previewResult() }), null);
  const dirty = commentingContextOf({ ...base, source: checkoutSource(), result: checkoutResult({ mode: 'branch' }) });
  assert.equal(dirty.diffLines, null, 'a dirty worktree fell back to branch mode: its diff is not GitHub\'s');
});

// ---- the adapter, against a fake store --------------------------------------------------

class Range {
  constructor(startLine, startCharacter, endLine, endCharacter) {
    this.start = { line: startLine, character: startCharacter };
    this.end = { line: endLine, character: endCharacter };
  }
}

/** The parts of VS Code the review comments use: comments, documents, messages, commands. */
function fakeEditor() {
  const comments = createCommentsApi();
  const commands = new Map();
  const seen = { errors: [], warnings: [], infos: [], contexts: {}, shown: [] };
  const documents = [];
  // Files on disk by URI string, which openTextDocument opens.
  const disk = new Map();
  const handlers = { open: new Set(), close: new Set(), active: new Set() };
  const subscribe = (set) => (handler) => { set.add(handler); return { dispose: () => set.delete(handler) }; };
  const makeDocument = (uri, { lineCount, isDirty = false, text = '' } = {}) => ({
    uri, lineCount: lineCount === undefined ? text.split(/\r\n|\n/).length : lineCount, isDirty, text, version: 1,
    getText() { return this.text; },
  });
  const open = (uri, options) => {
    const document = makeDocument(uri, options);
    documents.push(document);
    for (const h of handlers.open) h(document);
    return document;
  };
  // A WorkspaceEdit applied as VS Code does: positions are 0-based lines and characters.
  const applyEdit = async (edit) => {
    for (const { uri, range, newText } of edit.edits) {
      const document = documents.find((d) => d.uri.toString() === uri.toString());
      if (!document) return false;
      const lines = document.text.split('\n');
      const offset = ({ line, character }) => lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + character;
      document.text = document.text.slice(0, offset(range.start)) + newText + document.text.slice(offset(range.end));
      document.version++;
      document.isDirty = true;
    }
    seen.edits = (seen.edits || 0) + 1;
    return true;
  };
  const vscode = {
    ...baseStub, Range, comments: comments.api,
    workspace: { textDocuments: documents, onDidOpenTextDocument: subscribe(handlers.open), onDidCloseTextDocument: subscribe(handlers.close),
      openTextDocument: async (uri) => {
        const existing = documents.find((d) => d.uri.toString() === uri.toString());
        if (existing) return existing;
        if (!disk.has(uri.toString())) throw new Error('file not found');
        return open(uri, { text: disk.get(uri.toString()) });
      },
      applyEdit: (edit) => applyEdit(edit),
    },
    window: {
      activeTextEditor: undefined,
      onDidChangeActiveTextEditor: subscribe(handlers.active),
      showErrorMessage: async (m) => { seen.errors.push(m); },
      showWarningMessage: async (m) => { seen.warnings.push(m); },
      showInformationMessage: async (m) => { seen.infos.push(m); },
      showTextDocument: async (document) => { seen.shown.push(document.uri.toString()); },
    },
    commands: {
      registerCommand: (name, fn) => { commands.set(name, fn); return { dispose: () => commands.delete(name) }; },
      executeCommand: async (name, key, value) => { if (name === 'setContext') seen.contexts[key] = value; },
    },
  };
  return {
    vscode, comments, commands, seen, handlers, disk,
    run: (name, ...args) => commands.get(name)(...args),
    open: (uri, { lineCount = 100, isDirty = false, text } = {}) => open(uri, { lineCount: text === undefined ? lineCount : undefined, isDirty, text }),
    /** Makes `document` the active editor, with 1-based lines `from`..`to` selected (to the end of `to`). */
    activate(document, from = 1, to = from, { endCharacter = 1 } = {}) {
      vscode.window.activeTextEditor = { document, selection: { start: { line: from - 1, character: 0 }, end: { line: to - 1, character: endCharacter } } };
      for (const h of handlers.active) h(vscode.window.activeTextEditor);
    },
    close(document) {
      documents.splice(documents.indexOf(document), 1);
      for (const h of handlers.close) h(document);
    },
  };
}

/**
 * A store that holds the state a test gives it. Each mutation is recorded and answers with
 * the next answer queued for it (a result, or a function of the input), else `{ ok: true }`.
 */
function fakeStore(initial) {
  let state = initial;
  const listeners = new Set();
  const calls = [];
  const answers = {};
  const mutation = (name) => async (input) => {
    calls.push({ name, input });
    const answer = (answers[name] || []).shift();
    return typeof answer === 'function' ? answer(input) : answer || { ok: true };
  };
  return {
    calls, answers,
    getState: () => state,
    onDidChange(listener) { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
    publish(next, paths = null) { state = next; for (const l of [...listeners]) l({ paths }); },
    listenerCount: () => listeners.size,
    addComment: mutation('addComment'), addFileComment: mutation('addFileComment'), reply: mutation('reply'), setResolved: mutation('setResolved'),
    deletePendingComment: mutation('deletePendingComment'), editComment: mutation('editComment'),
  };
}

function setup({ state = ready(reviewModel({ threads: [thread(1)] })), source = prSource(), result = previewResult(), head = HEAD, open = [], atCommit = {} } = {}) {
  const editor = fakeEditor();
  const store = fakeStore(state);
  const session = { source, result };
  const heads = { value: head, reads: 0 };
  const contextListeners = new Set();
  const docs = open.map((uri) => editor.open(uri));
  // The review diffs opened to start a comment, as (path, line).
  const opened = [];
  const failures = { open: null };
  const reads = [];
  const comments = createReviewComments(editor.vscode, {
    store, getSession: () => session, repoRoot: () => REPO,
    readHead: async () => { heads.reads++; return heads.value; },
    contextEvents: [(listener) => { contextListeners.add(listener); return { dispose: () => contextListeners.delete(listener) }; }],
    headUri: (relPath) => (session.source.kind === 'checkout' ? fileDoc(relPath) : prDoc(relPath, 'head', session.result)),
    openDiff: async (relPath, line) => { if (failures.open) throw failures.open; opened.push([relPath, line]); },
    // Files at a commit, by `${oid}:${relPath}`.
    readAtCommit: async (oid, relPath) => { reads.push([oid, relPath]); return atCommit[`${oid}:${relPath}`] ?? null; },
  });
  const controller = editor.comments.controllers[0];
  return {
    editor, store, session, heads, comments, controller, docs, opened, failures, reads, atCommit,
    idle: () => comments.whenIdle(),
    contextChanged() { for (const l of contextListeners) l(); },
    threadsOn: (uri) => editor.comments.threadsOn(controller, uri),
    contextListenerCount: () => contextListeners.size,
    /** The commenting ranges of a document, 1-based and inclusive; null when no provider is set. */
    async rangesOf(document) {
      const provider = controller.commentingRangeProvider;
      if (!provider) return null;
      const ranges = await provider.provideCommentingRanges(document, { isCancellationRequested: false });
      return ranges.map((r) => [r.start.line + 1, r.end.line + 1]);
    },
    /** The reviewer starts a comment on 1-based lines `from`..`to` of a document. */
    draft: (uri, from, to = from) => editor.comments.startDraft(controller, uri, new Range(from - 1, 0, to - 1, 0)),
    submit: (command, t, text) => editor.comments.submit(editor.run, command, t, text),
  };
}

test('switching checkout PRs removes native drafts despite identical file URIs and diff spans', async () => {
  const env = setup({ source: checkoutSource(), result: checkoutResult(), open: [fileDoc('src/a.ts')] });
  await env.idle();
  const draft = env.draft(env.docs[0].uri, 12);
  const nextTarget = { ...TARGET, number: 8, headOid: OTHER_HEAD };
  const model = reviewModel(); model.pr = { ...model.pr, number: 8, headRefOid: OTHER_HEAD };
  env.session.source = { kind: 'checkout', pr: { number: 8 }, sha: OTHER_HEAD };
  env.heads.value = OTHER_HEAD;
  env.store.publish({ kind: 'ready', target: nextTarget, model });
  await env.idle();
  assert.equal(draft.disposed, true, 'native draft is removed from the editor on target change');
  assert.equal(env.controller.disposed, true);
  assert.equal((await env.submit(COMMANDS.startReview, draft, 'for the earlier PR')).sent, false);
  assert.equal(env.store.calls.length, 0);
  env.comments.dispose();
});

// ---- suggested changes (B2) ---------------------------------------------------------------

const FILE_TEXT = `${Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
// Written on lines 11–12 of the head unless a test moves it.
const suggesting = (body, over = {}) => comment(1, { body, commitOid: HEAD, originalCommitOid: HEAD, originalStartLine: 11, originalLine: 12, ...over });
const ORIGINAL = 'c'.repeat(40);

// Apply: a checkout of #7 at HEAD whose src/a.ts has a thread on lines 11-12.
async function applySetup({ body = 'nit:\n```suggestion\nNEW\n```', text = FILE_TEXT, atCommit = FILE_TEXT, atOriginal, commentOver = {}, source = checkoutSource(), threadOver = {} } = {}) {
  const m = reviewModel({ threads: [thread(1, { startLine: 11, line: 12, ...threadOver }, [suggesting(body, commentOver)])] });
  const result = source.kind === 'pr' ? previewResult() : checkoutResult();
  const env = setup({ state: ready(m), source, result,
    atCommit: { [`${HEAD}:src/a.ts`]: atCommit, ...(atOriginal === undefined ? {} : { [`${ORIGINAL}:src/a.ts`]: atOriginal }) } });
  await env.idle();
  const doc = env.editor.open(source.kind === 'pr' ? prDoc('src/a.ts', 'head') : fileDoc('src/a.ts'), { text, isDirty: false });
  await env.idle();
  const [t] = env.threadsOn(doc.uri);
  return { env, doc, c: t.comments[0], apply: () => env.editor.run(COMMANDS.applySuggestion, t.comments[0]) };
}

test('an apply re-checks after its waits: a document edited or a comment changed meanwhile is not edited', async () => {
  const edited = await applySetup();
  // The reviewer types while the file is read at the commit.
  const original = edited.env.reads.push.bind(edited.env.reads);
  edited.env.reads.push = (entry) => { edited.doc.version++; return original(entry); };
  await edited.apply();
  assert.deepEqual(edited.env.editor.seen.warnings, ['Impact Tree: src/a.ts changed while the suggestion was being applied; try again.']);
  assert.equal(edited.doc.text, FILE_TEXT);

  const changed = await applySetup();
  changed.env.reads.push = () => {
    changed.env.store.publish(ready(reviewModel({ threads: [thread(1, { startLine: 11, line: 12 }, [suggesting('```suggestion\nOTHER\n```')])] })), []);
  };
  await changed.apply();
  assert.deepEqual(changed.env.editor.seen.warnings, ['Impact Tree: the suggestion changed on GitHub while it was being applied; try again.']);
  assert.equal(changed.doc.text, FILE_TEXT);
});
