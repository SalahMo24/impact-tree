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
/** Requests sent and not answered. */
let requests = 0;
/** What Node itself has under way that ends with news for the extension: a git process, a file being read or written. */
const working = () => process.getActiveResourcesInfo().some((r) => /^(ProcessWrap|FSReq)/.test(r));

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
    requests++;
    try { return await nativeFetch(input instanceof Request ? new Request(local, input) : local, { ...init, redirect: 'error' }); } finally { requests--; }
  };
}

/** The comment boxes the person opened, as against those the extension did. @type {any[]} */
let boxes = [];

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
/** Every row, in order, as drawn. @returns {Promise<Array<{ row: any, item: any, label: string, desc: string, under: string, depth: number }>>} */
async function rows() {
  const { provider } = viewNow();
  /** @type {any[]} */
  const out = [];
  const walk = async (/** @type {any} */ parent, /** @type {string} */ under, /** @type {number} */ depth) => {
    for (const row of await provider.getChildren(parent)) {
      const item = await provider.getTreeItem(row);
      const label = words(typeof item.label === 'string' ? item.label : item.label?.label ?? path.basename(item.resourceUri?.path || ''));
      if (item.contextValue === 'spacer') continue;
      out.push({ row, item, label, desc: words(item.description), under, depth });
      if (item.collapsibleState && depth < 9) await walk(row, `${under}${label}/`, depth + 1);
    }
  };
  await walk(undefined, '', 0);
  return out;
}
/** A row's colour by what the editor's theme means by it. @param {any} item */
const colourOf = (item) => { const c = item.iconPath?.color?.id || ''; return /error/i.test(c) ? 'red ' : /warning/i.test(c) ? 'amber ' : c ? `${c} ` : ''; };
const lineOf = (/** @type {any} */ { item, label, desc }) => `${colourOf(item)}${label}${desc ? ` | ${desc}` : ''}${item.collapsibleState === 2 ? ' v' : ''}`;
/** @param {string} name a row's label, or `above > label` for the one under another row */
const rowNamed = async (name) => {
  const [label, above] = name.split(' > ').reverse();
  const all = (await rows()).filter((r) => !above || `/${r.under}`.includes(`/${above}/`));
  return all.find((r) => r.label === label) || all.find((r) => r.label.startsWith(label)) || notYet(`no row "${label}"; rows: ${all.map((r) => r.label).join(' | ')}`);
};

// ---- the review diff and its comments ------------------------------------------------------
/** Whose comments the actions below are about, by the name a person sees in the editor's Comments view: GitHub's, until `commentsOf`. */
let about = 'GitHub';
const controller = () => editor.controllers.find((/** @type {any} */ c) => c.label.includes(about)) || notYet(`no comment controller "${about}"`);
/** What the editor remembers for the extension in this workspace: `now` in the window, `kept` after a restart. */
const remembered = { now: new Map(), kept: '[]', refuses: false };
const sideOf = (/** @type {any} */ uri) => editor.sides.get(uri.toString()) || { path: uri.path, side: '?' };
const lines = (/** @type {any} */ range) => (range.start.line === range.end.line ? `${range.start.line + 1}` : `${range.start.line + 1}-${range.end.line + 1}`);
const bodyOf = (/** @type {any} */ c) => (typeof c.body === 'string' ? c.body : c.body.value);
const threadContext = (/** @type {any} */ t) => ({ commentController: controller().id, commentThread: t.contextValue || '', commentThreadIsEmpty: t.comments.length === 0 });
const commentContext = (/** @type {any} */ t, /** @type {any} */ c) => ({ ...threadContext(t), comment: c.contextValue || '' });
const replies = (/** @type {any} */ t) => (t.canReply ? offered('comments/commentThread/context', threadContext(t)) : []);
/** The document of the diff opened last: another pull request's diff of the file may still be open behind it. @param {string} file @param {'LEFT'|'RIGHT'} [side] */
const documentOf = (file, side = 'RIGHT') => [...editor.sides].reverse().filter(([, s]) => s.path === file && s.side === side).map(([uri]) => editor.documents.find((/** @type {any} */ d) => d.uri.toString() === uri)).find(Boolean)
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
  /** `reopen`: the same workspace after a restart, with what the editor had kept. `storage` null: an editor that gives the extension no folder. */
  async start({ github, impl, root, storage, settings, signedIn, scopes, token, reopen }) {
    editor.reset();
    boxes = [];
    about = 'GitHub';
    if (!reopen) remembered.kept = '[]';
    remembered.now = new Map(JSON.parse(remembered.kept));
    remembered.refuses = false;
    globalThis.fetch = windowFetch(github);
    process.chdir(root);
    const manifest = JSON.parse(fs.readFileSync(path.join(impl, 'package.json'), 'utf8'));
    editor.setup = { root, manifest, settings, signedIn, scopes, token };
    for (const [id, run] of Object.entries(typescriptServer(root, vscode))) editor.commands.set(id, run);
    /** @param {Map<string, any>} held */
    const memento = (held = new Map()) => ({ get: (/** @type {string} */ k, /** @type {any} */ d) => (held.has(k) ? held.get(k) : d), keys: () => [...held.keys()], setKeysForSync() {},
      async update(/** @type {string} */ k, /** @type {any} */ v) { if (v === undefined) held.delete(k); else held.set(k, JSON.parse(JSON.stringify(v))); } });
    // As VS Code does: the window has the new value at once, and the promise is about writing all of it down.
    const workspaceState = { ...memento(remembered.now), async update(/** @type {string} */ k, /** @type {any} */ v) {
      if (v === undefined) remembered.now.delete(k); else remembered.now.set(k, JSON.parse(JSON.stringify(v)));
      if (remembered.refuses) throw new Error('scripted: the editor could not write its storage');
      remembered.kept = JSON.stringify([...remembered.now]);
    } };
    const dir = (/** @type {string} */ name) => { const d = path.join(storage || `${root}-editor`, name); fs.mkdirSync(d, { recursive: true }); return Uri.file(d); };
    /** @type {any} */
    const context = { subscriptions: [], extensionPath: impl, extensionUri: Uri.file(impl), extensionMode: 3, extension: { id: 'golden.impact-tree', packageJSON: manifest }, workspaceState, globalState: memento(),
      storageUri: storage ? dir('workspace') : undefined, globalStorageUri: dir('global'), logUri: dir('logs'), secrets: { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
      asAbsolutePath: (/** @type {string} */ p) => path.join(impl, p), environmentVariableCollection: {} };
    // The one place the suite loads the system instead of starting it: an editor extension has no other door.
    // eslint-disable-next-line local/golden-imports
    const extension = require(path.join(impl, manifest.main));
    await extension.activate(context);
    editor.stop = async () => { await extension.deactivate?.(); for (const s of context.subscriptions.reverse()) await s.dispose(); };
  },
  async stop() { await editor.stop(); process.chdir(__dirname); await new Promise((r) => { setImmediate(() => setImmediate(r)); }); if (editor.problems.length) throw new Error(editor.problems.join('\n')); },
  /** Puts the window back as a person would before other work: closes comment boxes, reverts and closes the files, empties the summary, takes the ticks away. */
  async tidy() {
    editor.answers.length = 0;
    // The editor drops an unsent box of the person's own when it is closed.
    for (const t of boxes.splice(0)) if (!t.comments.length && controller().threads.includes(t)) t.dispose();
    for (const d of editor.documents.splice(0)) {
      if (d.isDirty) { d.text = fs.readFileSync(d.uri.fsPath, 'utf8'); d.version++; d.isDirty = false; editor.events.change.fire({ document: d }); }
      d.isClosed = true;
      editor.events.close.fire(d);
    }
    editor.active = undefined;
    editor.events.active.fire(undefined);
    if (editor.panels[0]?.page?.read().boxes.some(Boolean)) page().type('');
    const ticked = (await rows()).filter((r) => r.item.checkboxState);
    if (ticked.length) viewNow().ticks.fire({ items: ticked.map((r) => [r.row, 0]) });
  },
  /** What `tidy` could not put back: the next scenario must not start with it. `viewed`: GitHub's own marks tick files, so ticks are no leftovers. */
  async leftovers({ viewed } = { viewed: false }) {
    const all = await rows();
    return [
      ...(controller().threads.some((/** @type {any} */ t) => !t.comments.length || t.comments.some((/** @type {any} */ c) => c.mode === 0)) ? ['an open comment box'] : []),
      ...(editor.panels.length !== 1 ? ['no tab'] : page().read().boxes.some(Boolean) ? ['a summary'] : /Could not load/.test(page().read().text) ? ['a sign-in GitHub rejected'] : []),
      ...(!viewed && all.some((r) => r.item.checkboxState) ? ['a tick'] : []),
      ...(all.some((r) => /not synced|👁 …/.test(r.desc)) ? ['a mark on its way'] : []),
    ];
  },
  /** Moves the window to another scripted GitHub that holds the same commits, and forgets what was said. */
  next({ github }) {
    globalThis.fetch = windowFetch(github);
    for (const list of [editor.messages, editor.browser]) list.length = 0;
    editor.box = undefined;
    editor.panels[0].active = false;
  },
  /** What is under way: nothing only when nothing was twice, with every timer that was due run between; waits up to 50 ms for that. `held`: requests GitHub holds. */
  async ping({ held } = { held: 0 }) {
    const busy = () => (editor.waiting.length || held ? 0 : editor.busy);
    for (let calm = 0, until = Date.now() + 50; calm < 2 && !editor.problems.length && Date.now() < until;) {
      await new Promise((r) => { setTimeout(() => setImmediate(r), calm ? 0 : 1); });
      calm = busy() || working() || requests > held ? 0 : calm + 1;
    }
    return { busy: busy(), requests, working: working(), problems: editor.problems };
  },
  /** The words of the buttons the person will press in the prompts to come; closes the prompts held open by `think`. */
  answers(/** @type {string[]} */ list) { editor.answers.push(...list); editor.slow = false; editor.waiting.splice(0).forEach((/** @type {() => void} */ go) => go()); },
  /** Leaves the prompts to come open until `answers`. */
  think() { editor.slow = true; },
  /** Each row's own words by its label; the first of two rows with one label. */
  async tree() { return Object.fromEntries((await rows()).reverse().map((r) => [r.label, r.item.checkboxState === undefined ? r.desc : `[${r.item.checkboxState ? 'x' : ' '}] ${r.desc}`.trim()])); },
  /**
   * The tree as it is read from the top: a line per row, indented by depth, `colour name | words`
   * (red, amber or nothing); a row that starts open ends in ` v`. `under`: only what is below that row.
   */
  async outline({ under } = {}) {
    const all = await rows();
    const top = under === undefined ? null : await rowNamed(under);
    const at = top ? `${top.under}${top.label}/` : '';
    return all.filter((r) => r.under.startsWith(at) && r !== top).map((r) => '  '.repeat(r.depth - (top ? top.depth + 1 : 0)) + lineOf(r));
  },
  /** One row's own line of that. */
  line: async (name) => lineOf(await rowNamed(name)),
  /** What a row says when the pointer rests on it, and its status letter. */
  async hover(name) {
    const { item } = await rowNamed(name);
    const marks = item.resourceUri ? editor.decorators.map((/** @type {any} */ d) => d.provideFileDecoration(item.resourceUri, { isCancellationRequested: false })).filter(Boolean) : [];
    return { text: String(item.tooltip?.value ?? item.tooltip ?? ''), letter: marks[0]?.badge ?? null, tinted: marks.some((/** @type {any} */ m) => m.color), status: marks[0]?.tooltip ?? null };
  },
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
  /** From now on the editor's TypeScript server rejects what it is asked about callers. */
  server(/** @type {'fails'} */ how) { editor.commands.set('vscode.provideIncomingCalls', () => Promise.reject(new Error(`scripted: the server ${how}`))); },
  window: () => ({
    messages: editor.messages.map((/** @type {any} */ m) => `${m.kind}: ${m.text}${m.detail ? ` — ${m.detail}` : ''}${m.buttons.length && m.kind !== 'pick' ? ` [${m.buttons.join(', ')}]` : ''}`),
    browser: editor.browser, tabs: editor.panels.map((/** @type {any} */ p) => p.title), focused: editor.panels.some((/** @type {any} */ p) => p.active),
    clipboard: editor.clipboard, status: editor.bars.filter((/** @type {any} */ b) => b.shown).map((/** @type {any} */ b) => words(b.text)), summary: words(viewNow().message), selected: viewNow().selection.map((/** @type {any} */ r) => words(r.label ?? r.name)),
    editor: editor.active ? { ...sideOf(editor.active.document.uri), line: editor.active.selection.start.line + 1 } : null,
  }),
  document({ path: file, side }) { const d = documentOf(file, side); return { text: d.text, unsaved: d.isDirty }; },
  onDisk: (file) => fs.readFileSync(path.join(editor.setup.root, file), 'utf8'),
  /** The file changed on disk: the editor reads it again, as it does for a file without unsaved edits. */
  reload({ path: file }) { const d = documentOf(file); d.text = fs.readFileSync(d.uri.fsPath, 'utf8'); d.version++; editor.events.change.fire({ document: d }); },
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
  /** Turns to the comments of the controller whose name holds `name`. */
  commentsOf(name) {
    if (!editor.controllers.some((/** @type {any} */ c) => c.label.includes(name))) throw new Error(`no comments of "${name}"; there are: ${editor.controllers.map((/** @type {any} */ c) => c.label).join(', ')}`);
    about = name;
  },
  /** Whether the editor can write down what the extension asks it to remember. */
  storage(/** @type {'refuses'|'works'} */ how) { remembered.refuses = how === 'refuses'; },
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
    boxes.push(c.createCommentThread(d.uri, new Range(from - 1, 0, to - 1, 0), []));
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
