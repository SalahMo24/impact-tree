// @ts-check
'use strict';
// The `vscode` package the extension finds when the golden suite runs it: a finite stand-in for
// the editor. It keeps what a person would see and lets the host (../../host.js) press it. Its
// own API for that is `__editor`; everything else has VS Code's names and behaviour, and what the
// extension asks for beyond it is missing, so the need shows at once.

const fs = require('node:fs');
const path = require('node:path');
const { openPage } = require('../../page');

class Disposable { constructor(/** @type {() => any} */ fn) { this.dispose = fn; } }
class EventEmitter {
  constructor() {
    /** @type {Set<Function>} */
    this.listeners = new Set();
    this.event = (/** @type {Function} */ fn, /** @type {any} */ self, /** @type {any[]} */ into) => {
      const l = (/** @type {any} */ e) => fn.call(self, e);
      this.listeners.add(l);
      const d = new Disposable(() => this.listeners.delete(l));
      if (into) into.push(d);
      return d;
    };
  }
  /** @param {any} [e] */
  fire(e) { for (const l of [...this.listeners]) { try { l(e); } catch (error) { editor.problems.push(String(/** @type {Error} */ (error).stack)); } } }
  dispose() { this.listeners.clear(); }
}

class Uri {
  constructor(/** @type {any} */ { scheme, authority = '', path: p = '', query = '', fragment = '' }) { Object.assign(this, { scheme, authority, path: p, query, fragment }); }
  static file(/** @type {string} */ p) { return new Uri({ scheme: 'file', path: path.resolve(p).split(path.sep).join('/') }); }
  static from(/** @type {any} */ parts) { return new Uri({ ...parts, path: parts.path && !parts.path.startsWith('/') && parts.scheme !== 'untitled' ? `/${parts.path}` : parts.path }); }
  static parse(/** @type {string} */ s) {
    const m = /** @type {RegExpExecArray} */ (/^(?:([\w+.-]+):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/.exec(s));
    return new Uri({ scheme: m[1] || 'file', authority: m[2], path: decodeURIComponent(m[3]), query: decodeURIComponent(m[4] || ''), fragment: decodeURIComponent(m[5] || '') });
  }
  static joinPath(/** @type {any} */ u, /** @type {string[]} */ ...more) { return u.with({ path: path.posix.join(u.path, ...more) }); }
  get fsPath() { return /** @type {any} */ (this).path.split('/').join(path.sep); }
  with(/** @type {any} */ change) { return new Uri({ ...this, ...change }); }
  toString() {
    const { scheme, authority, path: p, query, fragment } = /** @type {any} */ (this);
    const enc = (/** @type {string} */ x) => encodeURIComponent(x).replace(/%2F/g, '/');
    return `${scheme}:${authority || scheme === 'file' ? `//${authority}` : ''}${enc(p)}${query ? `?${encodeURIComponent(query)}` : ''}${fragment ? `#${enc(fragment)}` : ''}`;
  }
  toJSON() { return { ...this, external: this.toString() }; }
}
class Position { constructor(/** @type {number} */ line, /** @type {number} */ character) { this.line = line; this.character = character; } }
class Range {
  constructor(/** @type {any} */ a, /** @type {any} */ b, /** @type {any} */ c = undefined, /** @type {any} */ d = undefined) {
    this.start = typeof a === 'number' ? new Position(a, b) : a;
    this.end = typeof a === 'number' ? new Position(c, d) : b;
  }
}
class Selection extends Range { get active() { return this.end; } get anchor() { return this.start; } }
class ThemeColor { constructor(/** @type {string} */ id) { this.id = id; } }
class ThemeIcon { constructor(/** @type {string} */ id, /** @type {any} */ color = undefined) { this.id = id; this.color = color; } }
/** @type {any} */ (ThemeIcon).File = new ThemeIcon('file');
/** @type {any} */ (ThemeIcon).Folder = new ThemeIcon('folder');
class MarkdownString { constructor(/** @type {string} */ value = '') { this.value = value; } appendMarkdown(/** @type {string} */ s) { this.value += s; return this; } }
class TreeItem {
  constructor(/** @type {any} */ label, /** @type {number} */ state = 0) {
    if (label instanceof Uri) this.resourceUri = label; else this.label = label;
    this.collapsibleState = state;
  }
}
class CodeLens { constructor(/** @type {any} */ range, /** @type {any} */ command) { this.range = range; this.command = command; } }
class WorkspaceEdit { constructor() { this.edits = /** @type {any[]} */ ([]); } replace(/** @type {any} */ uri, /** @type {any} */ range, /** @type {string} */ text) { this.edits.push({ uri, range, text }); } }

// ---- what the window holds ---------------------------------------------------------------

const newWindow = () => ({
  /** Set by the host. @type {{ root: string, manifest: any, settings: Record<string, any>, signedIn: string|null, scopes: string[], token: string }} */
  setup: /** @type {any} */ (null),
  /** Faults of a listener: VS Code logs them, a scenario fails on them. */ problems: /** @type {string[]} */ ([]),
  /** @type {string[]} */ log: [],
  /** @type {Array<{ kind: string, text: string, detail?: string, buttons: string[] }>} */ messages: [],
  /** Words of the buttons and choices the person will press, first match first. @type {string[]} */ answers: [],
  /** @type {string[]} */ browser: [],
  /** Everything put on the clipboard. @type {string[]} */ clipboard: [],
  /** @type {Map<string, any>} */ contexts: new Map(),
  /** @type {Map<string, Function>} */ commands: new Map(),
  /** @type {Map<string, any>} */ providers: new Map(),
  /** @type {any[]} */ documents: [],
  /** The two sides of each review diff opened, the last one opened last: what a document shows. @type {Map<string, { path: string, side: 'LEFT'|'RIGHT' }>} */ sides: new Map(),
  /** @type {any[]} */ controllers: [],
  /** @type {Map<string, any>} */ views: new Map(),
  /** @type {any[]} */ panels: [],
  /** @type {any[]} */ bars: [],
  /** @type {any[]} */ decorators: [],
  /** @type {any} */ active: undefined,
  /** Commands under way. */ busy: 0,
  /** The person takes their time: prompts stay open until `answers`. */ slow: false, waiting: /** @type {Array<() => void>} */ ([]),
});
const editor = newWindow();

/** The person's answer to a prompt, by its words; undefined closes it. @param {string[]} offered @returns {number} */
function answer(offered) {
  for (const [i, a] of editor.answers.entries()) {
    const at = offered.findIndex((o) => o.includes(a));
    if (at >= 0) { editor.answers.splice(i, 1); return at; }
  }
  return -1;
}
const message = (/** @type {string} */ kind) => async (/** @type {string} */ text, /** @type {any[]} */ ...rest) => {
  const options = rest[0] && typeof rest[0] === 'object' && !('title' in rest[0]) ? rest.shift() : {};
  const words = rest.map((b) => (typeof b === 'string' ? b : b.title));
  editor.messages.push({ kind: options.modal ? 'modal' : kind, text, ...(options.detail ? { detail: options.detail } : {}), buttons: words });
  await new Promise((r) => { if (editor.slow) editor.waiting.push(() => r(undefined)); else setImmediate(r); });
  const at = answer(words);
  return at < 0 ? undefined : rest[at];
};

const events = Object.fromEntries(['open', 'close', 'change', 'active', 'visible', 'selection', 'configuration', 'folders', 'sessions'].map((k) => [k, new EventEmitter()]));

/** @param {any} uri @param {string} text */
function makeDocument(uri, text) {
  const document = {
    uri, fileName: uri.fsPath, version: 1, isDirty: false, languageId: 'typescript', isClosed: false,
    text, getText() { return this.text; }, get lineCount() { return this.text.split(/\r?\n/).length; },
    lineAt(/** @type {number} */ n) { return { text: this.text.split(/\r?\n/)[n] }; },
    async save() { fs.writeFileSync(uri.fsPath, this.text); this.isDirty = false; return true; },
  };
  return document;
}
/** @param {any} uri */
async function openTextDocument(uri) {
  if (typeof uri === 'string') uri = Uri.file(uri);
  const open = editor.documents.find((d) => d.uri.toString() === uri.toString());
  if (open) return open;
  let text;
  if (uri.scheme === 'file') text = fs.readFileSync(uri.fsPath, 'utf8');
  else {
    const provider = editor.providers.get(uri.scheme);
    if (!provider) throw new Error(`cannot open ${uri.toString()}: no provider`);
    text = await provider.provideTextDocumentContent(uri, { isCancellationRequested: false, onCancellationRequested: () => new Disposable(() => {}) });
  }
  const document = makeDocument(uri, text);
  editor.documents.push(document);
  events.open.fire(document);
  return document;
}
/** @param {any} document @param {any} [options] */
function show(document, options = {}) {
  const range = options.selection || new Range(0, 0, 0, 0);
  editor.active = { document, selection: new Selection(range.start, range.end), viewColumn: 1, setDecorations() {}, revealRange() {} };
  events.active.fire(editor.active);
  return editor.active;
}

/** @type {Record<string, Function>} The editor's own commands. */
const builtIn = {
  setContext: (/** @type {string} */ key, /** @type {any} */ value) => { editor.contexts.set(key, value); },
  'vscode.diff': async (/** @type {any} */ left, /** @type {any} */ right, /** @type {string} */ _title, /** @type {any} */ options) => {
    const rel = (/** @type {any} */ u) => (u.scheme === 'file' ? path.relative(editor.setup.root, u.fsPath).split(path.sep).join('/') : u.path.replace(/^\/+/, ''));
    for (const uri of [left, right]) editor.sides.delete(uri.toString());
    editor.sides.set(left.toString(), { path: rel(right), side: 'LEFT' });
    editor.sides.set(right.toString(), { path: rel(right), side: 'RIGHT' });
    await openTextDocument(left);
    show(await openTextDocument(right), options);
  },
  'vscode.open': async (/** @type {any} */ uri, /** @type {any} */ options) => { show(await openTextDocument(uri), options); },
};

/** @param {string} id @param {string} label */
function createCommentController(id, label) {
  const controller = {
    id, label, options: {}, commentingRangeProvider: /** @type {any} */ (undefined), threads: /** @type {any[]} */ ([]), disposed: false,
    createCommentThread(/** @type {any} */ uri, /** @type {any} */ range, /** @type {any[]} */ comments) {
      if (controller.disposed) throw new Error('the comment controller is disposed');
      const thread = { uri, range, comments, label: undefined, contextValue: undefined, canReply: true, collapsibleState: 0, state: undefined,
        dispose() { controller.threads = controller.threads.filter((t) => t !== thread); } };
      controller.threads.push(thread);
      return thread;
    },
    dispose() { controller.disposed = true; controller.threads = []; editor.controllers = editor.controllers.filter((c) => c !== controller); },
  };
  editor.controllers.push(controller);
  return controller;
}

/** @param {string} viewType @param {string} title @param {any} at */
function createWebviewPanel(viewType, title, at) {
  const received = new EventEmitter(), gone = new EventEmitter();
  const state = { value: undefined };
  let html = '';
  const panel = {
    viewType, title, visible: true, active: !(at && at.preserveFocus), page: /** @type {any} */ (null), closed: false,
    webview: {
      cspSource: 'vscode-webview:', onDidReceiveMessage: received.event, options: {}, asWebviewUri: (/** @type {any} */ u) => u,
      get html() { return html; },
      set html(v) {
        html = v;
        panel.page = null;
        setImmediate(() => {
          if (html !== v || panel.closed) return;     // replaced before it loaded
          panel.page = openPage(v, { state, openLink: (url) => editor.browser.push(url), post: (m) => setImmediate(() => { if (!panel.closed) received.fire(m); }) });
        });
      },
      async postMessage(/** @type {any} */ m) { const page = panel.page; setImmediate(() => { if (page && page === panel.page) page.receive(m); }); return true; },
    },
    onDidDispose: gone.event, onDidChangeViewState: new EventEmitter().event, reveal(/** @type {any} */ _c, /** @type {boolean} */ keep) { panel.active = !keep; },
    dispose() { if (panel.closed) return; panel.closed = true; editor.panels = editor.panels.filter((p) => p !== panel); gone.fire(); },
  };
  editor.panels.push(panel);
  return panel;
}

const configurationDefaults = () => {
  const c = editor.setup.manifest.contributes.configuration;
  return Object.assign({}, ...[c].flat().map((b) => Object.fromEntries(Object.entries(b.properties || {}).map(([k, v]) => [k, /** @type {any} */ (v).default]))));
};

const vscode = {
  __editor: /** @type {any} */ (null), version: '1.100.0',
  Disposable, EventEmitter, Uri, Position, Range, Selection, ThemeColor, ThemeIcon, MarkdownString, TreeItem, CodeLens, WorkspaceEdit,
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
  CommentMode: { Editing: 0, Preview: 1 }, CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 }, CommentThreadState: { Unresolved: 0, Resolved: 1 },
  StatusBarAlignment: { Left: 1, Right: 2 }, ProgressLocation: { SourceControl: 1, Window: 10, Notification: 15 }, ViewColumn: { Active: -1, Beside: -2, One: 1 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 }, QuickPickItemKind: { Separator: -1, Default: 0 }, OverviewRulerLane: { Left: 1, Center: 2, Right: 4, Full: 7 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 }, SymbolKind: {},
  env: { appName: 'Visual Studio Code', appHost: 'desktop', isTelemetryEnabled: false, onDidChangeTelemetryEnabled: new EventEmitter().event, machineId: 'm', sessionId: 's', language: 'en', uriScheme: 'vscode',
    createTelemetryLogger: () => ({ logUsage() {}, logError() {}, dispose() {}, isUsageEnabled: false, isErrorsEnabled: false, onDidChangeEnableStates: new EventEmitter().event }),
    clipboard: { async writeText(/** @type {string} */ s) { editor.clipboard.push(s); } }, async openExternal(/** @type {any} */ u) { editor.browser.push(u.toString()); return true; } },
  extensions: { getExtension: () => undefined, onDidChange: new EventEmitter().event, all: [] },
  authentication: {
    onDidChangeSessions: events.sessions.event,
    async getSession(/** @type {string} */ provider, /** @type {string[]} */ _scopes, /** @type {any} */ options = {}) {
      if (provider !== 'github') return undefined;
      if (!editor.setup.signedIn && options.createIfNone && answer(['Allow']) === 0) editor.setup.signedIn = 'rev';
      return editor.setup.signedIn ? { id: '1', accessToken: editor.setup.token, scopes: editor.setup.scopes, account: { id: '1', label: editor.setup.signedIn } } : undefined;
    },
  },
  commands: {
    registerCommand(/** @type {string} */ id, /** @type {Function} */ fn, /** @type {any} */ self) {
      if (editor.commands.has(id)) throw new Error(`command '${id}' already exists`);
      editor.commands.set(id, (/** @type {any[]} */ ...a) => fn.apply(self, a));
      return new Disposable(() => editor.commands.delete(id));
    },
    async executeCommand(/** @type {string} */ id, /** @type {any[]} */ ...args) {
      const run = builtIn[id] || editor.commands.get(id);
      if (!run) { if (id.startsWith('vscode.') || id.startsWith('workbench.')) return undefined; throw new Error(`command '${id}' not found`); }
      return run(...args);
    },
    async getCommands() { return [...editor.commands.keys()]; },
  },
  window: {
    get activeTextEditor() { return editor.active; }, get visibleTextEditors() { return editor.active ? [editor.active] : []; },
    onDidChangeActiveTextEditor: events.active.event, onDidChangeVisibleTextEditors: events.visible.event, onDidChangeTextEditorSelection: events.selection.event,
    showInformationMessage: message('info'), showWarningMessage: message('warning'), showErrorMessage: message('error'),
    async showQuickPick(/** @type {any} */ items, /** @type {any} */ options = {}) {
      const list = await items;
      const words = list.map((/** @type {any} */ i) => (typeof i === 'string' ? i : i.label));
      editor.messages.push({ kind: 'pick', text: options.title || options.placeHolder || '', buttons: words });
      if (editor.slow) await new Promise((r) => { editor.waiting.push(() => r(undefined)); });
      const at = answer(words);
      return at < 0 ? undefined : list[at];
    },
    async showInputBox() { return undefined; },
    withProgress: async (/** @type {any} */ _o, /** @type {Function} */ task) => task({ report() {} }, { isCancellationRequested: false, onCancellationRequested: () => new Disposable(() => {}) }),
    createOutputChannel: () => ({ info: (/** @type {string} */ m) => editor.log.push(m), warn: (/** @type {string} */ m) => editor.log.push(m), error: (/** @type {string} */ m) => editor.log.push(m), appendLine: (/** @type {string} */ m) => editor.log.push(m), show() {}, dispose() {} }),
    createStatusBarItem() { const bar = { text: '', shown: false, show() { bar.shown = true; }, hide() { bar.shown = false; }, dispose() { editor.bars = editor.bars.filter((b) => b !== bar); } }; editor.bars.push(bar); return bar; },
    setStatusBarMessage: () => new Disposable(() => {}),
    createTreeView(/** @type {string} */ id, /** @type {any} */ options) {
      const ticks = new EventEmitter(), selection = new EventEmitter(), none = new EventEmitter();
      const view = { id, provider: options.treeDataProvider, ticks, message: undefined, badge: undefined, description: undefined, title: '', visible: true, selection: /** @type {any[]} */ ([]),
        onDidChangeCheckboxState: ticks.event, onDidChangeSelection: selection.event, onDidChangeVisibility: none.event, onDidExpandElement: none.event, onDidCollapseElement: none.event,
        async reveal(/** @type {any} */ row, /** @type {any} */ o = {}) { if (o.select !== false) { view.selection = [row]; selection.fire({ selection: [row] }); } }, dispose() { editor.views.delete(id); } };
      editor.views.set(id, view);
      return view;
    },
    createWebviewPanel, registerWebviewViewProvider: () => new Disposable(() => {}), registerFileDecorationProvider: (/** @type {any} */ provider) => { editor.decorators.push(provider); return new Disposable(() => { editor.decorators.splice(editor.decorators.indexOf(provider), 1); }); },
    createTextEditorDecorationType: () => ({ dispose() {} }), tabGroups: { all: [], activeTabGroup: undefined, onDidChangeTabs: new EventEmitter().event },
    async showTextDocument(/** @type {any} */ what, /** @type {any} */ options) { return show(what instanceof Uri ? await openTextDocument(what) : what, options); },
  },
  workspace: {
    get workspaceFolders() { return [{ uri: Uri.file(editor.setup.root), name: path.basename(editor.setup.root), index: 0 }]; }, get textDocuments() { return editor.documents; },
    getWorkspaceFolder: () => vscode.workspace.workspaceFolders[0], isTrusted: true,
    getConfiguration: (/** @type {string} */ section) => {
      const all = { ...configurationDefaults(), ...editor.setup.settings };
      const at = (/** @type {string} */ key) => all[section ? `${section}.${key}` : key];
      return { get: (/** @type {string} */ key, /** @type {any} */ fallback) => at(key) ?? fallback, has: (/** @type {string} */ key) => at(key) !== undefined, inspect: (/** @type {string} */ key) => ({ key, globalValue: at(key) }),
        async update(/** @type {string} */ key, /** @type {any} */ value) {
          const full = section ? `${section}.${key}` : key;
          editor.setup.settings[full] = value;
          events.configuration.fire({ affectsConfiguration: (/** @type {string} */ s) => full === s || full.startsWith(`${s}.`) });
        } };
    },
    onDidChangeConfiguration: events.configuration.event, onDidChangeWorkspaceFolders: events.folders.event, onDidOpenTextDocument: events.open.event, onDidCloseTextDocument: events.close.event,
    onDidChangeTextDocument: events.change.event, onDidSaveTextDocument: new EventEmitter().event, openTextDocument,
    registerTextDocumentContentProvider(/** @type {string} */ scheme, /** @type {any} */ provider) { editor.providers.set(scheme, provider); return new Disposable(() => editor.providers.delete(scheme)); },
    createFileSystemWatcher: () => ({ onDidChange: new EventEmitter().event, onDidCreate: new EventEmitter().event, onDidDelete: new EventEmitter().event, dispose() {} }),
    async applyEdit(/** @type {any} */ edit) {
      for (const { uri, range, text } of edit.edits) {
        const d = await openTextDocument(uri);
        const offset = (/** @type {any} */ p) => d.text.split('\n').slice(0, p.line).reduce((/** @type {number} */ n, /** @type {string} */ l) => n + l.length + 1, 0) + p.character;
        d.text = d.text.slice(0, offset(range.start)) + text + d.text.slice(offset(range.end));
        d.version++; d.isDirty = true;
        events.change.fire({ document: d });
      }
      return true;
    },
  },
  comments: { createCommentController },
  languages: { registerCodeLensProvider: () => new Disposable(() => {}), getDiagnostics: () => [], getLanguages: async () => ['typescript'], onDidChangeDiagnostics: new EventEmitter().event },
};
/** An empty window, as after the editor started. */
function reset() {
  for (const e of Object.values(events)) e.dispose();
  Object.assign(editor, newWindow());
}
vscode.__editor = Object.assign(editor, { events, openTextDocument, show, reset });

module.exports = vscode;
