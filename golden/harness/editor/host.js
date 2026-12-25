// @ts-check
'use strict';
// The extension host of golden windows, one after another: a process that loads the extension the way the editor
// does (its manifest's `main`, `activate(context)`, a `vscode` package on the resolve path) and
// presses what a person could press, named by the words on it. Buttons and menus come from the
// manifest and its `when` clauses, so an action that is not offered cannot be taken.
// Driven over IPC by golden/harness/window.js; it never looks inside the extension.

const fs = require('node:fs');
const path = require('node:path');
const vscode = /** @type {any} */ (require('./packages/vscode'));
const { typescriptServer } = require('./typescript');

const { __editor: editor, Range, Uri } = vscode;
const nativeFetch = globalThis.fetch;

/**
 * Route only GitHub API requests to this window's server. The host is a dedicated child
 * process reused across windows, so each window starts from the original fetch.
 * @param {string} github
 * @returns {typeof fetch}
 */
function windowFetch(github) {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== 'https://api.github.com') throw new Error('Unexpected network request in golden window');
    const local = github + url.pathname + url.search;
    return nativeFetch(input instanceof Request ? new Request(local, input) : local, { ...init, redirect: 'error' });
  };
}

/** Why an action is not possible now; the driver tries again until it is, or its time is up. */
class NotYet extends Error {}
const notYet = (/** @type {string} */ why) => { throw new NotYet(why); };

/** @param {string|undefined} clause a `when` clause @param {Record<string, any>} local */
function holds(clause, local) {
  if (!clause) return true;
  const value = (/** @type {string} */ k) => (k in local ? local[k] : editor.contexts.get(k));
  return clause.split('||').some((any) => any.split('&&').every((raw) => {
    const term = raw.trim();
    const cmp = /^([\w.]+)\s*(==|!=|=~)\s*(.+)$/.exec(term);
    if (!cmp) return term[0] === '!' ? !value(term.slice(1).trim()) : !!value(term);
    const have = value(cmp[1]);
    if (cmp[2] === '=~') { const re = /^\/(.*)\/(\w*)$/.exec(cmp[3]); return !!re && new RegExp(re[1], re[2]).test(String(have ?? '')); }
    const want = cmp[3].replace(/^'(.*)'$/, '$1');
    return (String(have ?? '') === want) === (cmp[2] === '==');
  }));
}
const commandOf = (/** @type {string} */ id) => editor.setup.manifest.contributes.commands.find((/** @type {any} */ c) => c.command === id) || { command: id, title: id };
/** The actions a menu offers. @param {string} menu @param {Record<string, any>} local @returns {Array<{ id: string, title: string }>} */
const offered = (menu, local) => (editor.setup.manifest.contributes.menus[menu] || [])
  .filter((/** @type {any} */ m) => m.command && holds(m.when, local) && holds(commandOf(m.command).enablement, local))
  .map((/** @type {any} */ m) => ({ id: m.command, title: commandOf(m.command).title.replace(/^Impact Tree: /, '') }));
/** @param {Array<{ id: string, title: string }>} from @param {string} title */
const pick = (from, title) => from.find((a) => a.title === title) || notYet(`"${title}" is not offered; offered: ${from.map((a) => a.title).join(', ') || 'nothing'}`);

/** Runs a command as a click does: the window goes on while it runs. @param {string} id @param {any[]} args */
function press(id, ...args) {
  editor.busy++;
  const run = editor.commands.get(id);
  if (!run) { editor.busy--; throw new Error(`the manifest offers ${id}, which the extension did not register`); }
  return Promise.resolve().then(() => run(...args)).then(() => null, (e) => String(e && e.message)).finally(() => { editor.busy--; });
}

// ---- the Review view -----------------------------------------------------------------------
const words = (/** @type {any} */ s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const viewNow = () => editor.views.get('impactTree.sources') || notYet('the Review view is not there');
/** Every row, in order, as drawn. @returns {Promise<Array<{ row: any, item: any, label: string, desc: string, under: string }>>} */
async function rows() {
  const { provider } = viewNow();
  /** @type {any[]} */
  const out = [];
  const walk = async (/** @type {any} */ parent, /** @type {string} */ under, /** @type {number} */ depth) => {
    for (const row of await provider.getChildren(parent)) {
      const item = await provider.getTreeItem(row);
      const label = words(typeof item.label === 'string' ? item.label : item.label?.label ?? path.basename(item.resourceUri?.path || ''));
      if (item.contextValue === 'spacer') continue;
      out.push({ row, item, label, desc: words(item.description), under });
      if (item.collapsibleState && depth < 9) await walk(row, `${under}${label}/`, depth + 1);
    }
  };
  await walk(undefined, '', 0);
  return out;
}
/** @param {string} name a row's label, or `above > label` for the one under another row */
const rowNamed = async (name) => {
  const [label, above] = name.split(' > ').reverse();
  const all = (await rows()).filter((r) => !above || `/${r.under}`.includes(`/${above}/`));
  return all.find((r) => r.label === label) || all.find((r) => r.label.startsWith(label)) || notYet(`no row "${label}"; rows: ${all.map((r) => r.label).join(' | ')}`);
};

// ---- the review diff and its comments ------------------------------------------------------
/** The comments that go to GitHub, by the name a person sees in the editor's Comments view. */
const controller = () => editor.controllers.find((/** @type {any} */ c) => /GitHub/.test(c.label)) || notYet('no comment controller');
const sideOf = (/** @type {any} */ uri) => editor.sides.get(uri.toString()) || { path: uri.path, side: '?' };
const lines = (/** @type {any} */ range) => (range.start.line === range.end.line ? `${range.start.line + 1}` : `${range.start.line + 1}-${range.end.line + 1}`);
const bodyOf = (/** @type {any} */ c) => (typeof c.body === 'string' ? c.body : c.body.value);
const threadContext = (/** @type {any} */ t) => ({ commentController: controller().id, commentThread: t.contextValue || '', commentThreadIsEmpty: t.comments.length === 0 });
const commentContext = (/** @type {any} */ t, /** @type {any} */ c) => ({ ...threadContext(t), comment: c.contextValue || '' });
const replies = (/** @type {any} */ t) => (t.canReply ? offered('comments/commentThread/context', threadContext(t)) : []);
/** @param {string} file @param {'LEFT'|'RIGHT'} [side] */
const documentOf = (file, side = 'RIGHT') => editor.documents.find((/** @type {any} */ d) => { const s = editor.sides.get(d.uri.toString()); return s && s.path === file && s.side === side; })
  || notYet(`${file} (${side}) is not open in the review diff`);
const describeThread = (/** @type {any} */ t) => ({
  path: sideOf(t.uri).path, side: sideOf(t.uri).side, lines: lines(t.range), label: t.label ?? null, open: t.collapsibleState === 1,
  actions: offered('comments/commentThread/title', threadContext(t)).map((a) => a.title), reply: replies(t).map((a) => a.title),
  comments: t.comments.map((/** @type {any} */ c) => ({ by: c.author.name, body: bodyOf(c), label: c.label ?? null, editing: c.mode === 0,
    actions: [...(c.mode === 0 ? [] : offered('comments/comment/title', commentContext(t, c))), ...(c.mode === 0 ? offered('comments/comment/context', commentContext(t, c)) : [])].map((a) => a.title),
    safe: typeof c.body === 'object' && !c.body.isTrusted && !c.body.supportHtml })),
});
/** The thread that holds a comment starting with these words, or the draft on `lines`. @param {string} start */
const threadWith = (start) => controller().threads.find((/** @type {any} */ t) => (start === '' ? !t.comments.length : t.comments.some((/** @type {any} */ c) => bodyOf(c).startsWith(start))))
  || notYet(`no thread with "${start}"; threads: ${controller().threads.map((/** @type {any} */ t) => t.comments.map(bodyOf).join('/')).join(' | ')}`);

const page = () => { const p = editor.panels[0]; return p ? p.page || notYet('the tab is still loading') : notYet('the Pull Request tab is not open'); };
const pressed = (/** @type {string|null} */ problem) => { if (problem) notYet(problem); };

/** @type {Record<string, (args: any) => any>} */
const ops = {
  async start({ github, impl, root, storage, settings, signedIn, scopes, token }) {
    editor.reset();
    globalThis.fetch = windowFetch(github);
    process.chdir(root);
    const manifest = JSON.parse(fs.readFileSync(path.join(impl, 'package.json'), 'utf8'));
    editor.setup = { root, manifest, settings, signedIn, scopes, token };
    for (const [id, run] of Object.entries(typescriptServer(root, vscode))) editor.commands.set(id, run);
    /** @param {Map<string, any>} held */
    const memento = (held = new Map()) => ({ get: (/** @type {string} */ k, /** @type {any} */ d) => (held.has(k) ? held.get(k) : d), keys: () => [...held.keys()], setKeysForSync() {},
      async update(/** @type {string} */ k, /** @type {any} */ v) { if (v === undefined) held.delete(k); else held.set(k, JSON.parse(JSON.stringify(v))); } });
    const dir = (/** @type {string} */ name) => { const d = path.join(storage, name); fs.mkdirSync(d, { recursive: true }); return Uri.file(d); };
    /** @type {any} */
    const context = { subscriptions: [], extensionPath: impl, extensionUri: Uri.file(impl), extensionMode: 3, extension: { id: 'golden.impact-tree', packageJSON: manifest }, workspaceState: memento(), globalState: memento(),
      storageUri: dir('workspace'), globalStorageUri: dir('global'), logUri: dir('logs'), secrets: { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
      asAbsolutePath: (/** @type {string} */ p) => path.join(impl, p), environmentVariableCollection: {} };
    // The one place the suite loads the system instead of starting it: an editor extension has no other door.
    // eslint-disable-next-line local/golden-imports
    const extension = require(path.join(impl, manifest.main));
    await extension.activate(context);
    editor.stop = async () => { await extension.deactivate?.(); for (const s of context.subscriptions.reverse()) await s.dispose(); };
  },
  async stop() { await editor.stop(); process.chdir(__dirname); await new Promise((r) => { setImmediate(() => setImmediate(r)); }); if (editor.problems.length) throw new Error(editor.problems.join('\n')); },
  /** Settled when nothing the person started is still running. */
  async ping() { await new Promise((r) => { setImmediate(() => setImmediate(r)); }); return { busy: editor.waiting.length ? 0 : editor.busy, problems: editor.problems }; },
  /** The words of the buttons the person will press in the prompts to come; closes the prompts held open by `think`. */
  answers(/** @type {string[]} */ list) { editor.answers.push(...list); editor.slow = false; editor.waiting.splice(0).forEach((/** @type {() => void} */ go) => go()); },
  /** Leaves the prompts to come open until `answers`. */
  think() { editor.slow = true; },
  /** Each row's own words by its label; the first of two rows with one label. */
  async tree() { return Object.fromEntries((await rows()).reverse().map((r) => [r.label, r.item.checkboxState === undefined ? r.desc : `[${r.item.checkboxState ? 'x' : ' '}] ${r.desc}`.trim()])); },
  async rowActions(label) { const r = await rowNamed(label); return offered('view/item/context', { view: 'impactTree.sources', viewItem: r.item.contextValue || '' }).map((a) => a.title); },
  async clickRow(label) { const r = await rowNamed(label); if (!r.item.command) throw new Error(`row "${label}" does nothing`); void press(r.item.command.command, ...(r.item.command.arguments || [])); },
  async rowAction({ row, title }) { const r = await rowNamed(row); void press(pick(offered('view/item/context', { view: 'impactTree.sources', viewItem: r.item.contextValue || '' }), title).id, r.row); },
  async tick({ row, on }) { const r = await rowNamed(row); if (r.item.checkboxState === undefined) throw new Error(`row "${row}" has no checkbox`); viewNow().ticks.fire({ items: [[r.row, on ? 1 : 0]] }); },
  /** Ticks every file row under a folder in one gesture. */
  async tickAll({ under, on }) { const all = (await rows()).filter((r) => r.under.endsWith(`${under}/`) && r.item.checkboxState !== undefined); viewNow().ticks.fire({ items: all.map((r) => [r.row, on ? 1 : 0]) }); },
  palette(title) {
    const c = editor.setup.manifest.contributes.commands.find((/** @type {any} */ x) => x.title.replace(/^Impact Tree: /, '') === title);
    if (!c) throw new Error(`no command "${title}"`);
    const rule = (editor.setup.manifest.contributes.menus.commandPalette || []).find((/** @type {any} */ m) => m.command === c.command);
    if (rule && !holds(rule.when, {})) notYet(`"${title}" is not in the command palette`);
    void press(c.command);
  },
  window: () => ({
    messages: editor.messages.map((/** @type {any} */ m) => `${m.kind}: ${m.text}${m.detail ? ` — ${m.detail}` : ''}${m.buttons.length && m.kind !== 'pick' ? ` [${m.buttons.join(', ')}]` : ''}`),
    browser: editor.browser, tabs: editor.panels.map((/** @type {any} */ p) => p.title), focused: editor.panels.some((/** @type {any} */ p) => p.active),
    status: editor.bars.filter((/** @type {any} */ b) => b.shown).map((/** @type {any} */ b) => words(b.text)), summary: words(viewNow().message), selected: viewNow().selection.map((/** @type {any} */ r) => words(r.label ?? r.name)),
    editor: editor.active ? { ...sideOf(editor.active.document.uri), line: editor.active.selection.start.line + 1 } : null,
  }),
  document({ path: file, side }) { const d = documentOf(file, side); return { text: d.text, unsaved: d.isDirty }; },
  onDisk: (file) => fs.readFileSync(path.join(editor.setup.root, file), 'utf8'),
  edit({ path: file, text }) { const d = documentOf(file); d.text = text; d.version++; d.isDirty = true; editor.events.change.fire({ document: d }); },
  select({ path: file, side, from, to, whole }) { editor.show(documentOf(file, side), { selection: new Range(from - 1, 0, whole ? to : to - 1, whole ? 0 : 1) }); },
  editorActions: () => offered('editor/context', {}).map((a) => a.title),
  editorAction(title) { void press(pick(offered('editor/context', {}), title).id); },
  // ---- the Pull Request tab
  page: () => page().read(),
  click(label) { pressed(page().click(label)); },
  type(text) { pressed(page().type(text)); },
  choose(label) { pressed(page().choose(label)); },
  closeTab() { if (!editor.panels[0]) notYet('no tab'); editor.panels[0].dispose(); },
  // ---- comments
  threads: () => controller().threads.map(describeThread),
  /** Where a comment box can be opened. */
  async commentable({ path: file, side }) {
    const c = controller();
    const list = c.commentingRangeProvider ? await c.commentingRangeProvider.provideCommentingRanges(documentOf(file, side), { isCancellationRequested: false }) : [];
    return (list || []).map(lines);
  },
  /** Opens a comment box on lines, as a drag over them does; the lines must take comments. */
  async openBox({ path: file, side, from, to = from }) {
    const d = documentOf(file, side), c = controller();
    if (!c.commentingRangeProvider) notYet('comments cannot be started');
    const ranges = await c.commentingRangeProvider.provideCommentingRanges(d, { isCancellationRequested: false });
    if (!(ranges || []).some((/** @type {any} */ r) => r.start.line <= from - 1 && from - 1 <= r.end.line)) notYet(`line ${from} of ${file} takes no comment`);
    c.createCommentThread(d.uri, new Range(from - 1, 0, to - 1, 0), []);
  },
  /** Writes in the box of the thread holding `thread` ('' for a new one) and presses a button. The box keeps its text when the command fails. */
  send({ thread, text, title }) {
    const t = threadWith(thread);
    editor.box = text;
    void press(pick(replies(t), title).id, { thread: t, text }).then((failed) => { if (!failed) editor.box = ''; });
  },
  box: () => editor.box ?? null,
  /** Folds or unfolds a thread, as a click on its header does. */
  fold({ thread, open }) { threadWith(thread).collapsibleState = open ? 1 : 0; },
  threadAction({ thread, title }) { const t = threadWith(thread); void press(pick(offered('comments/commentThread/title', threadContext(t)), title).id, t); },
  /** Presses an action of a comment; `text` is typed into it first, when it is open for editing. */
  commentAction({ comment, title, text }) {
    const t = threadWith(comment);
    const c = t.comments.find((/** @type {any} */ x) => bodyOf(x).startsWith(comment));
    const action = pick([...(c.mode === 0 ? [] : offered('comments/comment/title', commentContext(t, c))), ...(c.mode === 0 ? offered('comments/comment/context', commentContext(t, c)) : [])], title);
    if (text !== undefined) c.body = typeof c.body === 'string' ? text : { value: text };
    void press(action.id, c);
  },
  /** All the extension wrote anywhere, for the leak scan. */
  written: () => JSON.stringify([editor.log, editor.messages, editor.panels.map((/** @type {any} */ p) => p.webview.html), editor.browser]),
  log: () => editor.log,
};

process.on('unhandledRejection', (e) => { editor.problems.push(`unhandled rejection: ${/** @type {any} */ (e)?.stack || e}`); });
process.on('message', async (/** @type {any} */ { id, op, args }) => {
  try {
    const value = await ops[op](args);
    process.send?.({ id, value });
  } catch (e) {
    process.send?.({ id, error: String(/** @type {Error} */ (e)?.stack || e), notYet: e instanceof NotYet ? e.message : undefined });
  }
});
process.on('disconnect', () => process.exit(0));
