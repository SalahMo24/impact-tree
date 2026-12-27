// @ts-check
'use strict';
// The editor's TypeScript server: the real language service of the `typescript` package linked
// into the workspace, behind the provider commands an extension calls.

const fs = require('node:fs');
const path = require('node:path');

/**
 * @param {string} root the workspace
 * @param {{ Uri: any, Range: any, Position: any }} classes
 * @returns {Record<string, (...args: any[]) => any>} the provider commands
 */
function typescriptServer(root, { Uri, Range, Position }) {
  /** @type {any} */
  let service = null;
  /** @type {any} */
  let ts;
  /** @param {string} [dir] @returns {string[]} */
  const files = (dir = root) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === '.git' || e.name === 'node_modules') return [];
    if (e.isDirectory()) return files(path.join(dir, e.name));
    return /\.(tsx?|js)$/.test(e.name) ? [path.join(dir, e.name)] : [];
  });
  const text = (/** @type {string} */ f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined);
  const start = () => {
    if (service) return service;
    // The workspace's own package, as the editor would use it.
    // eslint-disable-next-line local/golden-imports
    ts = require(path.join(root, 'node_modules', 'typescript'));
    service = ts.createLanguageService({
      getCompilationSettings: () => ({ noLib: true, allowJs: true }), getScriptFileNames: () => files(), getCurrentDirectory: () => root, getDefaultLibFileName: () => '',
      getScriptVersion: (/** @type {string} */ f) => { try { return String(fs.statSync(f).mtimeMs); } catch { return '0'; } },
      getScriptSnapshot: (/** @type {string} */ f) => { const t = text(f); return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t); },
      fileExists: fs.existsSync, readFile: text,
    });
    return service;
  };
  const offsetOf = (/** @type {string} */ f, /** @type {any} */ p) => (text(f) || '').split('\n').slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
  const rangeOf = (/** @type {string} */ f, /** @type {any} */ span) => {
    const at = (/** @type {number} */ o) => { const before = (text(f) || '').slice(0, o).split('\n'); return new Position(before.length - 1, before[before.length - 1].length); };
    return new Range(at(span.start), at(span.start + span.length));
  };
  // Code at the top of a file is called by the file; VS Code's own extension names it so.
  const item = (/** @type {any} */ i) => ({ name: i.kind === 'module' && path.isAbsolute(i.name) ? path.basename(i.file) : i.name, detail: i.kind === 'module' && path.isAbsolute(i.name) ? path.relative(root, path.dirname(i.file)) : i.containerName || '', kind: 11, uri: Uri.file(i.file), range: rangeOf(i.file, i.span), selectionRange: rangeOf(i.file, i.selectionSpan) });
  return {
    'vscode.prepareCallHierarchy': (uri, position) => {
      const found = start().prepareCallHierarchy(uri.fsPath, offsetOf(uri.fsPath, position));
      return found ? [found].flat().map(item) : [];
    },
    'vscode.provideIncomingCalls': (of) => start().provideCallHierarchyIncomingCalls(of.uri.fsPath, offsetOf(of.uri.fsPath, of.selectionRange.start))
      .map((/** @type {any} */ c) => ({ from: item(c.from), fromRanges: c.fromSpans.map((/** @type {any} */ s) => rangeOf(c.from.file, s)) })),
    'vscode.executeReferenceProvider': (uri, position) => (start().getReferencesAtPosition(uri.fsPath, offsetOf(uri.fsPath, position)) || [])
      .map((/** @type {any} */ r) => ({ uri: Uri.file(r.fileName), range: rangeOf(r.fileName, r.textSpan) })),
  };
}

module.exports = { typescriptServer };
