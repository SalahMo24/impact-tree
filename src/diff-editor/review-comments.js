// @ts-check
'use strict';
// The pull request's review threads in the review diff, and starting, replying to,
// resolving and deleting them there, through VS Code's comments API. What is drawn and
// where commenting is offered is decided in `review-comments-model.js`; this adapter owns
// the comment controller, the threads it draws, and the commands its menus run.
//
// Only a review of a GitHub pull request shows any of it: a preview's `impacttree-pr:`
// documents, or a checkout's files on disk and their `impacttree-base:` base side while
// the worktree's HEAD is the pull request's head. Local and agent reviews get no
// commenting ranges (the provider is not even set) and no threads.
//
// Drawing follows the review store. A change event names the files whose threads changed,
// and only the open documents of those files are redrawn; a thread that is still there
// keeps its VS Code object (and with it an open reply box), and is only updated when what
// it shows changed. A new context (another pull request, a new result, a checkout moving)
// redraws every open document.
//
// A comment can also be started from the tree or Details (L5). VS Code's API cannot fill a
// comment box, so these open the file's review diff and add an empty draft thread there,
// on the line the comment is about. A draft remembers what it is for: a file comment (its
// submit sends a file-level thread), or a comment about a caller whose call is not in the
// diff (its submit appends a block naming the caller; the thread's label says so, and its
// title action drops it).
//
// Suggested changes (B2). "Suggest change" adds a thread whose one comment is a local
// draft already open for editing, holding a ```suggestion block with the selected head
// lines (VS Code cannot fill a comment box; a comment in edit mode is the way round it).
// Its buttons send it as a new comment, or Cancel drops it. "Apply suggestion" on a
// posted comment edits the checkout's file, unsaved, when the checkout is at the commit
// the suggestion was written on and the lines still read as they did then. What a block
// is and whether an apply may go ahead is decided in `suggestions.js`.

const path = require('path');
const { reviewDataOf } = require('../github/pr-review-store');
const {
  commentingContextOf, documentSide, commentableLines, acceptsComment, threadSpecsFor,
  rowCommentPlace, chooseCommentLine, withCallerContext, callerDraftLabel,
} = require('./review-comments-model');
const {
  parseSuggestions, suggestionBlock, applyDecision, linesChanged, suggestionEdit, splitLines, eolOf, linesOf,
} = require('./suggestions');

const CONTROLLER_ID = 'impactTree.review';
/** Set while the viewer has a pending review, so a new comment offers "Add review comment". */
const PENDING_CONTEXT_KEY = 'impactTree.reviewPending';
/** Set while the active editor shows a head-side file of the pull request's diff, where a change can be suggested. */
const SUGGEST_CONTEXT_KEY = 'impactTree.canSuggestChange';
/** The contextValue of a suggestion draft's comment, matched by its buttons' `when` clauses. */
const SUGGESTION_DRAFT = 'suggestionDraft';
const COMMANDS = Object.freeze({
  startReview: 'impactTree.review.startReview',
  commentNow: 'impactTree.review.commentNow',
  addToReview: 'impactTree.review.addReviewComment',
  reply: 'impactTree.review.reply',
  replyToReview: 'impactTree.review.replyToReview',
  resolve: 'impactTree.review.resolve',
  unresolve: 'impactTree.review.unresolve',
  deletePending: 'impactTree.review.deletePendingComment',
  editComment: 'impactTree.review.editComment',
  saveEdit: 'impactTree.review.saveEdit',
  cancelEdit: 'impactTree.review.cancelEdit',
  removeCallerContext: 'impactTree.review.removeCallerContext',
  suggestChange: 'impactTree.review.suggestChange',
  applySuggestion: 'impactTree.review.applySuggestion',
});
/** The label of a draft whose submit sends a file-level comment. */
const FILE_COMMENT_LABEL = 'File comment';

/**
 * A comment or reply that was not sent. The command rejects with it after the reason has
 * been shown: VS Code clears a comment box only once its command has completed, so the
 * rejection is what keeps the reviewer's text in the box (Q9).
 */
class CommentNotSentError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'CommentNotSentError';
  }
}

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => typeof v === 'object' && v !== null;
/** @param {unknown} body A comment's body: text or a MarkdownString. @returns {string|null} */
const bodyText = (body) => (typeof body === 'string' ? body : isObject(body) && typeof body.value === 'string' ? body.value : null);

/**
 * @typedef {import('./review-comments-model').CommentingContext} CommentingContext
 * @typedef {import('./review-comments-model').ThreadSpec} ThreadSpec
 * @typedef {import('./review-comments-model').CommentSpec} CommentSpec
 * @typedef {Pick<import('../github/pr-review-store').PullRequestReviewStore,
 *   'getState'|'onDidChange'|'addComment'|'addFileComment'|'reply'|'setResolved'|'deletePendingComment'|'editComment'>} ReviewStore
 * @typedef {{ dispose(): any }} Disposable
 * @typedef {import('./review-comments-model').CallerContext} CallerContext
 *
 * @typedef {object} Draft What a draft thread started from the tree or Details is for.
 * @property {string} relPath The file it is on.
 * @property {boolean} fileLevel Its submit sends a file-level comment.
 * @property {CallerContext|null} callerContext The caller its submit adds a block about;
 *   null once removed.
 *
 * @typedef {object} ReviewCommentsDeps
 * @property {ReviewStore} store
 * @property {() => { source: unknown, result: Record<string, any>|null }} getSession The
 *   session's current source and shown result (null while a run is under way).
 * @property {() => string} repoRoot Absolute path of the repository; may throw without one.
 * @property {() => Promise<string|null>} readHead The worktree's HEAD commit, or null when
 *   it cannot be read. Never rejects. Read only for a checkout.
 * @property {Array<(listener: () => void) => Disposable>} contextEvents Fired when the
 *   session's analysis, source or shown result may have changed.
 * @property {(message: string) => void} [log]
 * @property {(relPath: string) => any} [headUri] The address of a changed file's head side
 *   in the review diff (the document a draft is added to). Without it, and `openDiff`,
 *   comments cannot be started from the tree or Details.
 * @property {(relPath: string, line: number|null) => Promise<void>} [openDiff] Opens a
 *   changed file's review diff at a 1-based head line, or at its start for null.
 * @property {(oid: string, relPath: string) => Promise<string|null>} [readAtCommit] A file's
 *   text at a commit of the checkout, or null when it cannot be read. Never rejects.
 *   Without it, suggestions cannot be applied.
 */

/** The button that saves the text of a box that is gone. */
const COPY_TEXT = 'Copy my text';

/**
 * Creates the comment controller and registers its commands.
 *
 * Ownership: the returned object owns the controller, every thread it drew, its
 * subscriptions and commands; `dispose()` ends them all, and a draw still waiting on the
 * HEAD read publishes nothing afterwards.
 * @param {any} vscode
 * @param {ReviewCommentsDeps} deps
 * @returns {{ dispose(): void, whenIdle(): Promise<void>, commentOnRow: (row: any) => Promise<any>,
 *   commentOnRowWith: (row: any, text: string) => Promise<any>, commentOnCaller: (row: any, caller: CallerContext) => Promise<any>, revealThread: (threadId: unknown) => Promise<boolean> }}
 *   `whenIdle` settles once no draw is pending. `commentOnRow` starts a draft on a change,
 *   outside or file row; `commentOnCaller` one about a caller of a change; each resolves to
 *   the draft thread, or null when it could not be started (the reason is shown).
 *   `commentOnRowWith` starts one on a change's line that already holds `text`, open for
 *   editing; the reviewer sends it, or drops it. `revealThread` opens a thread's file in the
 *   review diff at its line.
 */
function createReviewComments(vscode, { store, getSession, repoRoot, readHead, contextEvents, log = () => {}, headUri, openDiff, readAtCommit }) {
  let disposed = false;
  const makeController = () => {
    const next = vscode.comments.createCommentController(CONTROLLER_ID, 'Impact Tree: GitHub review comment');
    next.options = { placeHolder: 'Leave a comment (Markdown)', prompt: 'Reply' };
    return next;
  };
  let controller = makeController();
  const targetKey = () => {
    const state = store.getState();
    const t = state.kind === 'none' ? null : state.target;
    return t ? `${t.owner}/${t.name}#${t.number}@${t.headOid}` : null;
  };
  let controllerKey = targetKey();

  // Drawn threads by document (its URI string), then by thread id. `resolved` is what the
  // thread was last drawn as, so only a change of it collapses or expands the thread.
  /** @type {Map<string, Map<string, { thread: any, signature: string, resolved: boolean }>>} */
  const drawn = new Map();
  // The review thread a drawn VS Code thread shows, and the comment a drawn comment is.
  /** @type {WeakMap<object, string>} */
  const threadIds = new WeakMap();
  /** @type {WeakMap<object, string>} */
  const commentIds = new WeakMap();
  // The thread a drawn comment is in, and the text it was drawn with (what Cancel restores).
  /** @type {WeakMap<object, any>} */
  const commentThreads = new WeakMap();
  /** @type {WeakMap<object, string>} */
  const originalBodies = new WeakMap();
  // Drafts started from the tree or Details, by their thread. A draft the reviewer starts
  // with "+" is not here, and is sent as a plain line comment.
  /** @type {WeakMap<object, Draft>} */
  const drafts = new WeakMap();
  // The comments of suggestion drafts. Their threads are created on the controller and
  // are not in `drawn`, so reconcile never redraws them; the controller disposes them.
  /** @type {WeakSet<object>} */
  const suggestionDrafts = new WeakSet();

  // What an earlier result of a checkout said about its base side, for the re-analysis.
  /** @type {{ headOid: string, baseSha: string, headPathOf: Record<string, string> }|null} */
  let retainedBase = null;

  /** @param {Promise<unknown>|unknown} shown @param {string} what */
  const own = (shown, what) => {
    Promise.resolve(shown).then(undefined, (e) => log(`review comments: ${what} failed: ${e && e.message}`));
  };
  /** @param {string} message */
  const showError = (message) => own(vscode.window.showErrorMessage(message), 'showing an error');

  // ---- context --------------------------------------------------------------------------

  /** @param {string|null} head @returns {CommentingContext|null} */
  function contextWith(head) {
    const state = store.getState();
    const target = state.kind === 'none' ? null : state.target;
    if (!target) return null;
    const { source, result } = getSession();
    let root = '';
    if (isObject(source) && source.kind === 'checkout') {
      try { root = repoRoot(); } catch { return null; }
    }
    const ctx = commentingContextOf({ target, source, result, head, repoRoot: root, retainedBase });
    if (ctx && ctx.kind === 'checkout' && ctx.baseSha) retainedBase = { headOid: ctx.headOid, baseSha: ctx.baseSha, headPathOf: ctx.headPathOf };
    return ctx;
  }

  /**
   * The context now. The HEAD read is the only wait; everything else is read after it, so
   * the answer is never older than the read.
   * @returns {Promise<CommentingContext|null>}
   */
  async function contextNow() {
    const { source } = getSession();
    const head = isObject(source) && source.kind === 'checkout' ? await readHead() : null;
    return disposed ? null : contextWith(head);
  }

  const rangeProvider = {
    /**
     * @param {{ uri: any, lineCount: number, isDirty?: boolean }} document
     * @param {{ isCancellationRequested?: boolean }} [token]
     */
    async provideCommentingRanges(document, token) {
      const ctx = await contextNow();
      if (!ctx || disposed || (token && token.isCancellationRequested)) return [];
      // Without loaded data it is unknown whether a review is pending, so which button a
      // new comment needs: wait for it.
      if (!reviewDataOf(store.getState())) return [];
      const at = documentSide(document.uri, ctx);
      // Unsaved edits move the lines away from the commit GitHub has.
      if (!at || (document.uri.scheme === 'file' && document.isDirty)) return [];
      return commentableLines(ctx, at, document.lineCount).map(([lo, hi]) => new vscode.Range(lo - 1, 0, hi - 1, 0));
    },
  };

  // ---- drawing ----------------------------------------------------------------------------

  /** @param {string} text */
  function markdown(text) {
    const body = new vscode.MarkdownString(text);
    // Text from GitHub: no command links, no HTML, no icons.
    body.isTrusted = false;
    body.supportHtml = false;
    body.supportThemeIcons = false;
    return body;
  }

  /** @param {CommentSpec} c */
  function toComment(c) {
    const body = markdown(c.body);
    const when = new Date(c.createdAt);
    const comment = {
      body, mode: vscode.CommentMode.Preview, contextValue: c.contextValue,
      author: { name: c.author, ...(c.avatarUrl ? { iconPath: vscode.Uri.parse(c.avatarUrl) } : {}) },
      ...(c.pending ? { label: 'Pending' } : {}),
      ...(Number.isNaN(when.getTime()) ? {} : { timestamp: when }),
    };
    commentIds.set(comment, c.id);
    originalBodies.set(comment, c.body);
    return comment;
  }

  /** @param {any} thread @param {ThreadSpec} spec */
  function describe(thread, spec) {
    thread.comments = spec.comments.map(toComment);
    for (const comment of thread.comments) commentThreads.set(comment, thread);
    thread.label = spec.label;
    thread.contextValue = spec.contextValue;
    thread.canReply = spec.canReply;
    if (vscode.CommentThreadState) thread.state = spec.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
  }

  /** @param {any} thread Whether the reviewer has a comment of it open for editing. */
  const isEditing = (thread) => thread.comments.some((/** @type {any} */ c) => c.mode === vscode.CommentMode.Editing);

  /** @param {string} key */
  function disposeDocument(key) {
    const threads = drawn.get(key);
    if (!threads) return;
    for (const { thread } of threads.values()) thread.dispose();
    drawn.delete(key);
  }

  /**
   * Makes a document's threads those of `specs`: removes the rest, creates the new ones,
   * and updates in place the ones whose id persists and whose content changed.
   * @param {any} uri
   * @param {ThreadSpec[]} specs
   */
  function reconcile(uri, specs) {
    const key = uri.toString();
    const threads = drawn.get(key) || new Map();
    const wanted = new Set(specs.map((s) => s.id));
    for (const [id, d] of threads) {
      if (!wanted.has(id)) { d.thread.dispose(); threads.delete(id); }
    }
    for (const spec of specs) {
      const signature = JSON.stringify(spec);
      const existing = threads.get(spec.id);
      if (existing && existing.signature === signature) continue;
      // Replacing the comments would throw away an open edit. The old signature stays, so
      // the thread is redrawn from the data when the edit ends (`endEdit`).
      if (existing && isEditing(existing.thread)) continue;
      const range = new vscode.Range(spec.startLine - 1, 0, spec.line - 1, 0);
      const collapsed = spec.resolved ? vscode.CommentThreadCollapsibleState.Collapsed : vscode.CommentThreadCollapsibleState.Expanded;
      if (!existing) {
        const thread = controller.createCommentThread(uri, range, []);
        threadIds.set(thread, spec.id);
        describe(thread, spec);
        thread.collapsibleState = collapsed;
        threads.set(spec.id, { thread, signature, resolved: spec.resolved });
        continue;
      }
      const { thread } = existing;
      if (thread.range.start.line !== spec.startLine - 1 || thread.range.end.line !== spec.line - 1) thread.range = range;
      describe(thread, spec);
      // Collapse a thread when it becomes resolved, expand it when it is reopened; leave
      // it as the reviewer set it otherwise.
      if (existing.resolved !== spec.resolved) thread.collapsibleState = collapsed;
      existing.signature = signature;
      existing.resolved = spec.resolved;
    }
    if (threads.size) drawn.set(key, threads); else drawn.delete(key);
  }

  // What the last draw was made for: the context's identity, whether data was loaded, and
  // the result whose lines the ranges came from.
  /** @type {string|null} */
  let shownKey = null;
  /** @type {unknown} */
  let shownResult = null;
  /** @type {CommentingContext|null} */
  let shownContext = null;

  /** @type {boolean|null} */
  let suggestShown = null;
  // Whether the active editor is the head side of a file in the diff, by the last draw's
  // context (the command checks again when run).
  function showSuggestKey() {
    const editor = vscode.window.activeTextEditor;
    const ctx = shownContext;
    const at = ctx && editor && editor.document && reviewDataOf(store.getState()) ? documentSide(editor.document.uri, ctx) : null;
    const can = !!(ctx && at && at.side === 'RIGHT' && at.exact && ctx.diffLines && ctx.diffLines[at.path]);
    if (can === suggestShown) return;
    suggestShown = can;
    own(vscode.commands.executeCommand('setContext', SUGGEST_CONTEXT_KEY, can), 'setting the suggest-change context');
  }

  /**
   * @param {{ all: boolean, paths: Set<string>, uris: Set<string> }} work
   * @param {CommentingContext|null} ctx
   */
  function draw(work, ctx) {
    const data = ctx ? reviewDataOf(store.getState()) : null;
    const key = ctx === null ? 'none'
      : JSON.stringify([ctx.kind, ctx.number, ctx.headOid, ctx.kind === 'pr' ? ctx.revision : ctx.baseSha, data !== null]);
    const result = ctx ? getSession().result : null;
    shownContext = ctx;
    showSuggestKey();
    const changed = key !== shownKey || result !== shownResult;
    if (changed) {
      shownKey = key;
      shownResult = result;
      // Setting the provider again is what makes VS Code ask for the ranges again.
      controller.commentingRangeProvider = ctx ? rangeProvider : undefined;
    }
    const all = work.all || changed;
    /** @type {any[]} */
    const open = vscode.workspace.textDocuments || [];
    const openKeys = new Set(open.map((d) => d.uri.toString()));
    for (const document of open) {
      const at = ctx ? documentSide(document.uri, ctx) : null;
      if (!all && !work.uris.has(document.uri.toString()) && !(at && work.paths.has(at.path))) continue;
      reconcile(document.uri, at && data ? threadSpecsFor(data, at.path, at.side) : []);
    }
    for (const key2 of [...drawn.keys()]) if (!openKeys.has(key2)) disposeDocument(key2);
  }

  // Draw requests accumulate here while a draw waits for the HEAD read; one loop at a time
  // takes them, so a later request is never overtaken by an earlier one.
  let wanted = { all: false, paths: new Set(), uris: new Set() };
  let wantedAny = false;
  /** @type {Promise<void>|null} */
  let drawing = null;

  /** @param {{ all?: boolean, paths?: string[], uris?: string[] }} request */
  function want({ all = false, paths = [], uris = [] }) {
    if (disposed) return;
    const nextKey = targetKey();
    if (nextKey !== controllerKey && controllerKey !== null) {
      // Disposing the controller also removes drafts created by VS Code's '+' action,
      // which are not exposed to us until submission. File URIs alone cannot own them.
      controller.dispose();
      drawn.clear();
      retainedBase = null;
      controller = makeController();
      shownKey = null;
      all = true;
    }
    controllerKey = nextKey;
    wanted.all = wanted.all || all;
    for (const p of paths) wanted.paths.add(p);
    for (const u of uris) wanted.uris.add(u);
    wantedAny = true;
    kick();
  }

  function kick() {
    if (drawing || disposed || !wantedAny) return;
    // Owned: failures are logged, and the loop ends on dispose before drawing anything.
    drawing = drawLoop()
      .catch((e) => log(`review comments: drawing threads failed: ${e && e.message}`))
      .finally(() => { drawing = null; kick(); });
  }

  async function drawLoop() {
    while (wantedAny && !disposed) {
      const work = wanted;
      wanted = { all: false, paths: new Set(), uris: new Set() };
      wantedAny = false;
      const ctx = await contextNow();
      if (disposed) return;
      draw(work, ctx);
    }
  }

  // ---- store state ------------------------------------------------------------------------

  /** @type {boolean|null} */
  let pendingShown = null;
  function showPendingKey() {
    const data = reviewDataOf(store.getState());
    const pending = !!(data && data.pendingReview);
    if (pending === pendingShown) return;
    pendingShown = pending;
    own(vscode.commands.executeCommand('setContext', PENDING_CONTEXT_KEY, pending), 'setting the pending-review context');
  }

  // One warning per failed load, not per document. A failed load is never shown as "no
  // threads": the threads of the last load stay drawn, and the warning says which.
  /** @type {Error|null} */
  let warnedFor = null;
  function warnOnFailure() {
    const state = store.getState();
    if (state.kind !== 'failed') return;
    if (warnedFor === state.error) return;
    warnedFor = state.error;
    const which = state.target ? `pull request #${state.target.number}` : 'the pull request';
    const shown = state.previous ? 'The threads shown are from the last load.' : 'No threads are shown, which does not mean there are none.';
    own(vscode.window.showWarningMessage(`Impact Tree: the review threads of ${which} could not be loaded — ${state.error.message}. ${shown} Refresh to try again.`),
      'showing a warning');
  }

  // ---- commands ---------------------------------------------------------------------------

  /** @param {unknown} arg @returns {{ thread: any, text: string }|null} A comment box's thread and text. */
  const replyOf = (arg) => (isObject(arg) && isObject(arg.thread) && typeof arg.text === 'string' ? { thread: arg.thread, text: arg.text } : null);
  /**
   * A suggestion draft's thread and the text VS Code has put in its comment.
   * @param {unknown} arg @returns {{ thread: any, text: string }|null}
   */
  const suggestionOf = (arg) => {
    if (!isObject(arg) || !suggestionDrafts.has(arg)) return null;
    const thread = commentThreads.get(arg), text = bodyText(arg.body);
    return thread && text !== null ? { thread, text } : null;
  };
  /** @param {unknown} arg @returns {any} The thread a title action or a comment box belongs to. */
  const threadOf = (arg) => (isObject(arg) && isObject(arg.thread) ? arg.thread : arg);

  /** @typedef {{ owner: any, number: number|null, text: string }} Box A box being sent: its controller, its pull request, its text. */
  /** @param {string} text @returns {Box} */
  const boxNow = (text) => {
    const state = store.getState();
    return { owner: controller, number: state.kind !== 'none' && state.target ? state.target.number : null, text };
  };

  /**
   * Shows why a comment was not sent and rejects, which keeps its text in the box. A box closes with
   * its pull request (`want`), so when the reviewer has left that one, the text is offered to copy.
   * @param {string} what What failed, as "could not <what>".
   * @param {string} why
   * @param {Box} box
   * @returns {never}
   */
  function notSent(what, why, box) {
    if (box.owner === controller) {
      const message = `Impact Tree: could not ${what} — ${why}. Your text is still in the comment box.`;
      showError(message);
      throw new CommentNotSentError(message);
    }
    const message = `Impact Tree: could not ${what} (pull request #${box.number}) — ${why}. Its box closed when you left that pull request.`;
    own(Promise.resolve(vscode.window.showErrorMessage(message, COPY_TEXT))
      .then((answer) => (answer === COPY_TEXT ? vscode.env.clipboard.writeText(box.text) : undefined)), 'offering the text to copy');
    throw new CommentNotSentError(message);
  }

  /** @param {string} text */
  const isBlank = (text) => {
    if (text.trim() !== '') return false;
    own(vscode.window.showWarningMessage('Impact Tree: write the comment first.'), 'showing a warning');
    return true;
  };

  /**
   * What is sent for the text of a box: the text, and after it the caller block when the
   * box is a draft about a caller (the block's permalink is at the reviewed head commit).
   * @param {any} thread
   * @param {string} text
   * @param {string} what What is being sent, for the failure.
   * @param {Box} box
   * @returns {string}
   */
  function bodyFor(thread, text, what, box) {
    const draft = drafts.get(thread);
    if (!draft || !draft.callerContext) return text;
    const state = store.getState();
    if (state.kind === 'none' || !state.target) notSent(what, 'no pull request is under review', box);
    return withCallerContext(text, draft.callerContext, state.target);
  }

  /**
   * A file comment from its draft: on the same file of the pull request under review.
   * @param {'startReview'|'commentNow'|'addToReview'} mode
   * @param {any} thread
   * @param {Draft} draft
   * @param {string} text
   * @param {string} what
   * @param {Box} box
   */
  async function addFileComment(mode, thread, draft, text, what, box) {
    const forTarget = targetKey();
    const ctx = await contextNow();
    const at = ctx && documentSide(thread.uri, ctx);
    if (forTarget !== targetKey()) notSent(what, 'the pull request changed while this comment was being sent', box);
    if (!ctx || !at || at.path !== draft.relPath) notSent(what, 'this document is not a side of the pull request under review', box);
    const result = await store.addFileComment({ path: draft.relPath, body: bodyFor(thread, text, what, box), mode });
    if (!result.ok) notSent(`${what} on ${draft.relPath}`, result.error.message, box);
    thread.dispose();
  }

  /**
   * A new thread from the comment box of a range the reviewer picked, or of a draft
   * started from the tree or Details.
   * @param {'startReview'|'commentNow'|'addToReview'} mode
   * @param {unknown} arg VS Code's `CommentReply`: the new (empty) thread and the text; or
   *   a suggestion draft's comment, from its buttons.
   */
  async function addComment(mode, arg) {
    const reply = replyOf(arg) || suggestionOf(arg);
    if (!reply || isBlank(reply.text)) return;
    const { thread, text } = reply;
    const box = boxNow(text);
    const forTarget = targetKey();
    const what = { startReview: 'start a review with this comment', commentNow: 'post this comment', addToReview: 'add this comment to your review' }[mode];
    const draft = drafts.get(thread);
    if (draft && draft.fileLevel) { await addFileComment(mode, thread, draft, text, what, box); return; }
    if (!thread.range) notSent(what, 'it is not on a line', box);
    const startLine = thread.range.start.line + 1, line = thread.range.end.line + 1;
    const where = startLine === line ? `line ${line}` : `lines ${startLine}–${line}`;
    const ctx = await contextNow();
    const at = ctx && documentSide(thread.uri, ctx);
    if (forTarget !== targetKey()) notSent(what, 'the pull request changed while this comment was being sent', box);
    const document = (vscode.workspace.textDocuments || []).find((/** @type {any} */ d) => d.uri.toString() === thread.uri.toString());
    if (thread.uri.scheme === 'file' && (!document || document.isDirty)) notSent(what, 'the checkout document has unsaved changes', box);
    if (!ctx || !at) notSent(what, 'this document is not a side of the pull request under review', box);
    if (!acceptsComment(ctx, at, startLine, line)) {
      notSent(what, `${where} of ${at.path}${at.side === 'LEFT' ? ' (base)' : ''} are not all in one hunk of the pull request's diff, where GitHub takes comments`, box);
    }
    const body = bodyFor(thread, text, what, box);
    const result = await store.addComment({ path: at.path, side: at.side, line, ...(startLine < line ? { startLine } : {}), body, mode });
    if (!result.ok) notSent(`${what} on ${at.path} ${where}`, result.error.message, box);
    // The store has reloaded, so the thread is drawn from GitHub's data; the draft goes.
    thread.dispose();
  }

  /** @param {unknown} arg VS Code's `CommentReply` for a drawn thread. */
  async function reply(arg) {
    const r = replyOf(arg);
    if (!r || isBlank(r.text)) return;
    const box = boxNow(r.text);
    const data = reviewDataOf(store.getState());
    const what = data && data.pendingReview ? 'add this reply to your review' : 'post this reply';
    const threadId = threadIds.get(r.thread);
    if (!threadId) notSent(what, 'the thread is no longer shown; refresh and try again', box);
    const result = await store.reply({ threadId, body: bodyFor(r.thread, r.text, what, box) });
    if (!result.ok) notSent(what, result.error.message, box);
  }

  /** @param {unknown} arg The draft thread, from its title action. */
  function removeCallerContext(arg) {
    const thread = threadOf(arg);
    const draft = isObject(thread) ? drafts.get(thread) : undefined;
    if (!draft || !draft.callerContext) return;
    draft.callerContext = null;
    thread.label = undefined;
    thread.contextValue = '';
  }

  // ---- starting a comment from the tree or Details ----------------------------------------

  /** @param {string} message */
  const tell = (message) => own(vscode.window.showWarningMessage(`Impact Tree: ${message}`), 'showing a warning');

  /**
   * The context a draft can be started in, or null after saying why not.
   * @returns {Promise<CommentingContext|null>}
   */
  async function draftContext() {
    if (!headUri || !openDiff) { tell('comments cannot be started here.'); return null; }
    const ctx = await contextNow();
    if (disposed) return null;
    if (!ctx) { tell('comments can be started only on the pull request under review, as previewed or checked out at its head.'); return null; }
    if (!reviewDataOf(store.getState())) { tell('the review threads are not loaded yet, so a comment cannot be started.'); return null; }
    return ctx;
  }

  /**
   * The head side of a file of the pull request, as a document address and its side.
   * @param {CommentingContext} ctx
   * @param {string} relPath
   */
  function headOf(ctx, relPath) {
    const uri = /** @type {(relPath: string) => any} */ (headUri)(relPath);
    const at = documentSide(uri, ctx);
    return at && at.side === 'RIGHT' && at.path === relPath ? { uri, at } : null;
  }

  /**
   * Opens the file's review diff at `line` and adds an empty draft thread there.
   * @param {any} uri
   * @param {number} line 1-based.
   * @param {Draft} draft
   * @param {string|undefined} label
   * @param {string} [text] A text the draft opens with, in edit mode, for the reviewer to
   *   change and send (the agent's note, "Post to the PR"); without it the box is empty.
   */
  async function openDraft(uri, line, draft, label, text) {
    const owner = controller;
    const forTarget = targetKey();
    await /** @type {(relPath: string, line: number|null) => Promise<void>} */ (openDiff)(draft.relPath, line);
    if (disposed || owner !== controller || forTarget !== targetKey()) return null;
    const thread = controller.createCommentThread(uri, new vscode.Range(line - 1, 0, line - 1, 0), []);
    drafts.set(thread, draft);
    thread.canReply = true;
    thread.label = label;
    thread.contextValue = draft.callerContext ? 'callerContext' : '';
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    if (text !== undefined) {
      // As a suggestion draft: VS Code cannot fill a comment box, so the text is a comment
      // already open for editing, with the same buttons. Nothing is sent until one is pressed.
      const comment = { body: markdown(text), mode: vscode.CommentMode.Editing, contextValue: SUGGESTION_DRAFT,
        author: { name: 'you' }, label: 'Draft · from your agent' };
      suggestionDrafts.add(comment);
      commentThreads.set(comment, thread);
      thread.comments = [comment];
      thread.canReply = false;
    }
    return thread;
  }

  /**
   * Starts a draft for a row: a file comment on line 1 of a file row, or a line comment on
   * a change's or outside row's line (`chooseCommentLine`).
   * @param {any} row
   * @param {CallerContext|null} [callerContext] The caller the comment is about.
   * @param {string} [text] The text the draft opens with, for a line comment; see `openDraft`.
   * @returns {Promise<any>} The draft thread, or null.
   */
  async function commentOnRow(row, callerContext = null, text = undefined) {
    const fileLevel = isObject(row) && (row.type === 'reviewFile' || row.type === 'file');
    const place = fileLevel ? null : isObject(row) ? rowCommentPlace(/** @type {any} */ (row)) : null;
    if (!fileLevel && !place) return null;
    const relPath = fileLevel ? row.relPath : /** @type {import('./review-comments-model').CommentPlace} */ (place).relPath;
    const ctx = await draftContext();
    if (!ctx) return null;
    const head = headOf(ctx, relPath);
    if (!head) { tell(`${relPath} is not shown as part of the pull request under review.`); return null; }
    if (fileLevel) return openDraft(head.uri, 1, { relPath, fileLevel: true, callerContext: null }, FILE_COMMENT_LABEL);
    if (!head.at.exact || !ctx.diffLines) { tell(`the lines GitHub's diff of ${relPath} shows are not known for this result, so a comment cannot be placed.`); return null; }
    const choice = chooseCommentLine(commentableLines(ctx, head.at, Number.MAX_SAFE_INTEGER), /** @type {import('./review-comments-model').CommentPlace} */ (place));
    if ('problem' in choice) { tell(`cannot comment here: ${choice.problem}.`); return null; }
    return openDraft(head.uri, choice.line, { relPath, fileLevel: false, callerContext },
      callerContext ? callerDraftLabel(callerContext) : undefined, text);
  }

  /**
   * Starts a comment about a caller of a change. A call on a line GitHub's diff shows is
   * commented on directly; any other is commented on the change, with the caller's block
   * added after the text.
   * @param {any} row The change row the caller is under.
   * @param {CallerContext} caller
   * @returns {Promise<any>} The draft thread, or null.
   */
  async function commentOnCaller(row, caller) {
    const ctx = await draftContext();
    if (!ctx) return null;
    const head = headOf(ctx, caller.relPath);
    if (head && acceptsComment(ctx, head.at, caller.siteLine, caller.siteLine)) {
      return openDraft(head.uri, caller.siteLine, { relPath: caller.relPath, fileLevel: false, callerContext: null }, undefined);
    }
    return commentOnRow(row, caller);
  }

  /**
   * Opens a thread's file in the review diff, at its line when it has one on the head
   * side; a file-level, outdated or base-side thread opens the file's diff.
   * @param {unknown} threadId
   * @returns {Promise<boolean>} False, after saying why, when the thread is not in the
   *   loaded review or its file cannot be opened.
   */
  async function revealThread(threadId) {
    const data = reviewDataOf(store.getState());
    const thread = typeof threadId === 'string' && data ? data.threads.find((t) => t.id === threadId) : undefined;
    if (!thread || !openDiff) { tell('that thread is not in the loaded review any more.'); return false; }
    try {
      await openDiff(thread.path, thread.side === 'RIGHT' ? thread.line : null);
    } catch (e) {
      log(`review comments: could not open ${thread.path}: ${/** @type {Error} */ (e).message}`);
      tell(`cannot open ${thread.path}: ${/** @type {Error} */ (e).message}`);
      return false;
    }
    return true;
  }

  /** @param {boolean} resolved @param {unknown} arg */
  async function setResolved(resolved, arg) {
    const thread = threadOf(arg);
    const threadId = isObject(thread) ? threadIds.get(thread) : undefined;
    if (!threadId) return;
    const result = await store.setResolved({ threadId, resolved });
    if (!result.ok) showError(`Impact Tree: could not ${resolved ? 'resolve' : 'unresolve'} the thread — ${result.error.message}`);
  }

  /** @param {unknown} arg The comment, from its title action. */
  async function deletePending(arg) {
    const commentId = isObject(arg) ? commentIds.get(arg) : undefined;
    if (!commentId) return;
    const result = await store.deletePendingComment({ commentId });
    if (!result.ok) showError(`Impact Tree: could not delete the pending comment — ${result.error.message}`);
  }

  /**
   * Leaves edit mode and draws the thread again from the data, which an edit may have held back.
   * @param {any} comment
   * @param {any} thread
   */
  function endEdit(comment, thread) {
    comment.mode = vscode.CommentMode.Preview;
    thread.comments = [...thread.comments];
    want({ uris: [thread.uri.toString()] });
  }

  /** @param {unknown} arg The comment, from its title action. */
  function editComment(arg) {
    const thread = isObject(arg) && /\bcanEdit\b/.test(arg.contextValue || '') ? commentThreads.get(arg) : undefined;
    if (!thread) return;
    /** @type {any} */ (arg).mode = vscode.CommentMode.Editing;
    // VS Code notices only a reassignment.
    thread.comments = [...thread.comments];
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
  }

  /** @param {unknown} arg The comment being edited; VS Code has put the edited text in its body. */
  async function saveEdit(arg) {
    const commentId = isObject(arg) ? commentIds.get(arg) : undefined;
    const thread = isObject(arg) ? commentThreads.get(arg) : undefined;
    const text = isObject(arg) ? bodyText(arg.body) : null;
    if (!commentId || !thread || text === null || isBlank(text)) return;
    const box = boxNow(text);
    const result = await store.editComment({ commentId, body: text });
    if (!result.ok) notSent('save your edit', result.error.message, box);
    // The store has reloaded; until the thread is drawn from that, show the new text.
    const comment = /** @type {any} */ (arg);
    comment.body = markdown(text);
    originalBodies.set(comment, text);
    endEdit(comment, thread);
  }

  /** @param {unknown} arg The comment being edited. A suggestion draft is dropped. */
  function cancelEdit(arg) {
    if (isObject(arg) && suggestionDrafts.has(arg)) {
      const draft = commentThreads.get(arg);
      if (draft) draft.dispose();
      return;
    }
    const thread = isObject(arg) ? commentThreads.get(arg) : undefined;
    const original = isObject(arg) ? originalBodies.get(arg) : undefined;
    if (!thread || original === undefined) return;
    const comment = /** @type {any} */ (arg);
    comment.body = markdown(original);
    endEdit(comment, thread);
  }

  // ---- suggested changes -----------------------------------------------------------------

  /** @param {any} uri @returns {any} The open document at `uri`, if any. */
  const openDocument = (uri) => (vscode.workspace.textDocuments || []).find((/** @type {any} */ d) => d.uri.toString() === uri.toString());

  /**
   * Adds a suggestion draft on lines of the head side: a thread whose one comment is open
   * for editing, holding a ```suggestion block with the lines' current text.
   * @param {unknown} arg From an empty new thread's title action, that thread (it becomes
   *   the suggestion's, on its lines); otherwise the active editor's selection, or its
   *   cursor line, is used.
   * @returns {Promise<any>} The draft thread, or null after saying why not.
   */
  async function suggestChange(arg) {
    const fromThread = isObject(arg) && isObject(arg.uri) && isObject(arg.range) && Array.isArray(arg.comments) ? arg : null;
    /** @type {any} */
    let uri;
    // 1-based, inclusive.
    let startLine, line;
    if (fromThread) {
      if (fromThread.comments.length) { tell('a change can be suggested only from a new comment.'); return null; }
      const draft = drafts.get(fromThread);
      if (draft && draft.fileLevel) { tell('a file comment cannot hold a suggestion; start a comment on the lines instead.'); return null; }
      uri = fromThread.uri;
      startLine = fromThread.range.start.line + 1;
      line = fromThread.range.end.line + 1;
    } else {
      const editor = vscode.window.activeTextEditor;
      if (!editor) { tell('open the head side of a file of the pull request to suggest a change.'); return null; }
      const { start, end } = editor.selection;
      uri = editor.document.uri;
      startLine = start.line + 1;
      // A selection ending at the start of a line (whole lines selected) does not take that line.
      line = (end.line > start.line && end.character === 0 ? end.line - 1 : end.line) + 1;
    }
    const owner = controller;
    const forTarget = targetKey();
    const ctx = await contextNow();
    if (disposed) return null;
    if (!ctx) { tell('changes can be suggested only on the pull request under review, as previewed or checked out at its head.'); return null; }
    if (owner !== controller || forTarget !== targetKey()) { tell('the pull request changed while the suggestion was being started.'); return null; }
    if (!reviewDataOf(store.getState())) { tell('the review threads are not loaded yet, so a change cannot be suggested.'); return null; }
    const at = documentSide(uri, ctx);
    if (!at || at.side !== 'RIGHT') { tell('a change can be suggested only on the head side of the pull request\'s diff, where GitHub applies suggestions.'); return null; }
    const document = openDocument(uri);
    if (!document) { tell(`${at.path} is not open.`); return null; }
    if (uri.scheme === 'file' && document.isDirty) { tell(`${at.path} has unsaved changes, so its lines are not the ones GitHub has; save or undo them first.`); return null; }
    if (!acceptsComment(ctx, at, startLine, line)) {
      tell(`${linesOf(at.path, startLine, line)} ${startLine === line ? 'is not' : 'are not all'} in one hunk of the pull request's diff, where GitHub takes comments.`);
      return null;
    }
    const lines = splitLines(document.getText()).slice(startLine - 1, line);
    if (fromThread) fromThread.dispose();
    const thread = controller.createCommentThread(uri, new vscode.Range(startLine - 1, 0, line - 1, 0), []);
    const comment = {
      // The file's text, shown only while editing; untrusted all the same.
      body: markdown(suggestionBlock(lines)), mode: vscode.CommentMode.Editing, contextValue: SUGGESTION_DRAFT,
      author: { name: 'you' }, label: 'Suggestion · draft',
    };
    suggestionDrafts.add(comment);
    commentThreads.set(comment, thread);
    thread.comments = [comment];
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    return thread;
  }

  /**
   * A thread and comment of the loaded review, by id.
   * @param {string} threadId @param {string} commentId
   */
  function findComment(threadId, commentId) {
    const data = reviewDataOf(store.getState());
    const thread = data ? data.threads.find((t) => t.id === threadId) : undefined;
    const comment = thread ? thread.comments.find((c) => c.id === commentId) : undefined;
    return thread && comment ? { thread, comment } : null;
  }

  /** @param {string} message A sentence, shown as it is after "Impact Tree: ". */
  const refuse = (message) => { tell(message); return false; };

  /**
   * Applies a comment's suggestion to the checkout's file: replaces the thread's lines with
   * it in the document, unsaved, after `applyDecision` and `linesChanged` allow it. Every
   * wait (HEAD, the document, the file at the commit) is followed by a check that the pull
   * request, the comment and the document are still the ones decided on.
   * @param {unknown} arg The comment, from its title action.
   * @returns {Promise<boolean>} Whether the edit was made; false after saying why not.
   */
  async function applySuggestion(arg) {
    const commentId = isObject(arg) ? commentIds.get(arg) : undefined;
    const shown = isObject(arg) ? commentThreads.get(arg) : undefined;
    const threadId = shown ? threadIds.get(shown) : undefined;
    const found = commentId && threadId ? findComment(threadId, commentId) : null;
    const state = store.getState();
    if (!found || !commentId || !threadId || state.kind === 'none' || !state.target) {
      return refuse('that suggestion is not in the loaded review any more; refresh and try again.');
    }
    const ids = { threadId, commentId };
    const target = state.target;
    const owner = controller;
    const forTarget = targetKey();
    const { source } = getSession();
    const checkout = isObject(source) && source.kind === 'checkout';
    const head = checkout ? await readHead() : null;
    if (disposed) return false;
    const plan = applyDecision({ checkout, suggestions: parseSuggestions(found.comment.body), thread: found.thread,
      commitOid: found.comment.commitOid, head, targetHead: target.headOid,
      origin: { commitOid: found.comment.originalCommitOid, startLine: found.comment.originalStartLine, line: found.comment.originalLine } });
    if (!plan.ok) return refuse(plan.reason);
    const commit = /** @type {string} */ (head);
    if (!readAtCommit) return refuse('suggestions cannot be applied here.');
    let root;
    try { root = repoRoot(); } catch { return refuse('no repository is open, so the suggestion cannot be applied.'); }
    const uri = vscode.Uri.file(path.join(root, ...plan.path.split('/')));
    /** @type {any} */
    let document;
    try {
      document = await vscode.workspace.openTextDocument(uri);
    } catch (e) {
      return refuse(`cannot open ${plan.path}: ${/** @type {Error} */ (e).message}`);
    }
    const version = document.version;
    const text = document.getText();
    // The commit checked above, not HEAD again, whatever the checkout does meanwhile.
    // Two comparisons: the working file against the head (no local edit of those lines),
    // and the head against the commit the suggestion was written on (GitHub moves a
    // comment forward, so the lines the reviewer saw may differ from the head's).
    const atCommit = await readAtCommit(commit, plan.path);
    if (disposed) return false;
    if (atCommit === null) return refuse(`${plan.path} could not be read at ${commit.slice(0, 7)}, so its lines cannot be compared.`);
    const origin = plan.origin.commitOid === commit ? atCommit : await readAtCommit(plan.origin.commitOid, plan.path);
    if (disposed) return false;
    if (origin === null) {
      return refuse(`${plan.path} could not be read at ${plan.origin.commitOid.slice(0, 7)}, the commit the suggestion was written on; fetch it, or apply the suggestion on GitHub.`);
    }
    const working = splitLines(text);
    const headLines = splitLines(atCommit);
    const changed = linesChanged(plan, working, headLines) || linesChanged(plan, headLines, splitLines(origin), plan.origin.startLine);
    if (changed) return refuse(changed);
    if (owner !== controller || forTarget !== targetKey()) return refuse('the pull request under review changed, so the suggestion was not applied.');
    const again = findComment(ids.threadId, ids.commentId);
    if (!again || again.comment.body !== found.comment.body || again.thread.line !== found.thread.line
      || again.thread.startLine !== found.thread.startLine) {
      return refuse('the suggestion changed on GitHub while it was being applied; try again.');
    }
    if (document.version !== version) return refuse(`${plan.path} changed while the suggestion was being applied; try again.`);
    const e = suggestionEdit(working, plan.startLine, plan.line, plan.text, eolOf(text));
    const edit = new vscode.WorkspaceEdit();
    edit.replace(uri, new vscode.Range(e.start.line, e.start.character, e.end.line, e.end.character), e.text);
    if (!(await vscode.workspace.applyEdit(edit))) return refuse(`VS Code did not apply the suggestion to ${plan.path}.`);
    const where = plan.startLine === plan.line ? `line ${plan.line}` : `lines ${plan.startLine}–${plan.line}`;
    own(vscode.window.showTextDocument(document, { preview: false, selection: new vscode.Range(plan.startLine - 1, 0, plan.startLine - 1, 0) }),
      'showing the file');
    own(vscode.window.showInformationMessage(`Impact Tree: Suggestion applied to ${plan.path} ${where}; save to keep it.`), 'showing a message');
    return true;
  }

  /** @type {Disposable[]} */
  const subscriptions = [
    store.onDidChange(({ paths }) => {
      showPendingKey();
      warnOnFailure();
      want(paths === null ? { all: true } : { paths });
    }),
    ...contextEvents.map((event) => event(() => want({}))),
    vscode.workspace.onDidOpenTextDocument((/** @type {any} */ document) => want({ uris: [document.uri.toString()] })),
    vscode.workspace.onDidCloseTextDocument((/** @type {any} */ document) => disposeDocument(document.uri.toString())),
    vscode.commands.registerCommand(COMMANDS.startReview, (/** @type {unknown} */ arg) => addComment('startReview', arg)),
    vscode.commands.registerCommand(COMMANDS.commentNow, (/** @type {unknown} */ arg) => addComment('commentNow', arg)),
    vscode.commands.registerCommand(COMMANDS.addToReview, (/** @type {unknown} */ arg) => addComment('addToReview', arg)),
    vscode.commands.registerCommand(COMMANDS.reply, reply),
    vscode.commands.registerCommand(COMMANDS.replyToReview, reply),
    vscode.commands.registerCommand(COMMANDS.resolve, (/** @type {unknown} */ arg) => setResolved(true, arg)),
    vscode.commands.registerCommand(COMMANDS.unresolve, (/** @type {unknown} */ arg) => setResolved(false, arg)),
    vscode.commands.registerCommand(COMMANDS.deletePending, deletePending),
    vscode.commands.registerCommand(COMMANDS.editComment, editComment),
    vscode.commands.registerCommand(COMMANDS.saveEdit, saveEdit),
    vscode.commands.registerCommand(COMMANDS.cancelEdit, cancelEdit),
    vscode.commands.registerCommand(COMMANDS.removeCallerContext, removeCallerContext),
    vscode.commands.registerCommand(COMMANDS.suggestChange, async (/** @type {unknown} */ arg) => { await suggestChange(arg); }),
    vscode.commands.registerCommand(COMMANDS.applySuggestion, async (/** @type {unknown} */ arg) => { await applySuggestion(arg); }),
    vscode.window.onDidChangeActiveTextEditor(() => showSuggestKey()),
  ];

  showPendingKey();
  want({ all: true });

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of subscriptions) s.dispose();
      for (const key of [...drawn.keys()]) disposeDocument(key);
      controller.dispose();
    },
    async whenIdle() {
      while (drawing) await drawing;
    },
    commentOnRow: (/** @type {any} */ row) => commentOnRow(row),
    commentOnRowWith: (/** @type {any} */ row, /** @type {string} */ text) => commentOnRow(row, null, text),
    commentOnCaller,
    revealThread,
  };
}

module.exports = { createReviewComments, CommentNotSentError, CONTROLLER_ID, PENDING_CONTEXT_KEY, SUGGEST_CONTEXT_KEY, COMMANDS, FILE_COMMENT_LABEL, SUGGESTION_DRAFT };
