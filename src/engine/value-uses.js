// @ts-check
'use strict';
// Whether a TypeScript/JavaScript function that has callers is also handed on without being
// called (`const table = [f]`, `on('x', f)`): calls made through such a use are in no caller
// list, so "every caller was updated" cannot be said. Asked only before that would be said
// (src/engine/analyze.js), with the references of the resolver that found the callers.

const { nodeAt, referenceKindOfNode } = require('./edges-jsx');
const { CALLER_CODES } = require('./reason-codes');

/** `require('…')` or `await import('…')`, whose destructuring is an import. @param {any} ts @param {any} node */
function isModuleLoad(ts, node) {
  const call = node && ts.isAwaitExpression(node) ? node.expression : node;
  return !!call && ts.isCallExpression(call)
    && (call.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(call.expression) && call.expression.text === 'require'));
}

/**
 * Whether `node` is exported the CommonJS way: `module.exports = f`, `exports.x = f`,
 * `module.exports = { f, x: f }`. As `export { f }`, that hands it to importers, whose own
 * uses are references too.
 * @param {any} ts @param {any} node
 */
function isCommonJsExport(ts, node) {
  let k = node;
  while (ts.isShorthandPropertyAssignment(k.parent) || (ts.isPropertyAssignment(k.parent) && k.parent.initializer === k)
    || ts.isObjectLiteralExpression(k.parent)) k = k.parent;
  const p = k.parent;
  return ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.right === k
    && /^(module\.)?exports\b/.test(p.left.getText());
}

/** Whether `node` names what its parent declares. @param {any} ts @param {any} node */
function isDeclaredName(ts, node) {
  const p = node.parent;
  if (p.name !== node) return false;
  return ts.isFunctionLike(p) || ts.isClassLike(p) || ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p)
    || ts.isPropertySignature(p) || ts.isPropertyAssignment(p);
}

/**
 * Whether the reference `node` hands the function on. Not when it is called, rendered
 * (`<F />`), imported, exported, declared, only named in a type or a comment, tested with
 * `typeof`, assigned to, or read for a member of its own (`F.displayName`). `(f)(1)` and
 * `f!(1)` do count: TypeScript's call hierarchy lists neither as a caller.
 * @param {any} ts @param {any} node
 * @returns {boolean}
 */
function handsOn(ts, node) {
  // In a comment (`{@link f}`) the innermost node is what the comment stands in.
  if (!node || !node.parent || !(ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node))) return false;
  if (referenceKindOfNode(ts, node) !== 'other' || isDeclaredName(ts, node)) return false;
  for (let k = node.parent; k && !ts.isStatement(k); k = k.parent) if (ts.isTypeNode(k) && !ts.isExpressionWithTypeArguments(k)) return false;
  // `a.f` and `a['f']` are used as a whole.
  const whole = (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    || (ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) ? node.parent : node;
  const p = whole.parent;
  if ((ts.isJsxOpeningLikeElement(p) || ts.isJsxClosingElement(p)) && p.tagName === whole) return false;
  if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && p.expression === whole) return false;
  if (ts.isTypeOfExpression(p)) return false;
  if (ts.isPropertyAccessExpression(p) && p.expression === whole) return /^(call|apply|bind)$/.test(p.name.text);
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.EqualsToken && p.left === whole) return false;
  if (ts.isBindingElement(p)) {
    // In { run = f } the imported name is run. Its default f is a separate value.
    if (p.initializer === whole) return true;
    let root = p;
    while (ts.isBindingElement(root) || ts.isObjectBindingPattern(root)) root = root.parent;
    return !(ts.isVariableDeclaration(root) && isModuleLoad(ts, root.initializer));
  }
  return !isCommonJsExport(ts, whole);
}

/**
 * Why callers of a function may be missing though some were found, or null when every
 * reference is accounted for. A callback in a test can hide a call even though
 * tests do not count as stale production callers.
 * @param {any} ts The TypeScript compiler module.
 * @param {Array<{ file: string, start: number|null }>} refs Its references, UTF-16 offsets.
 * @param {{ readText: (file: string) => string|null, skipFile?: (file: string) => boolean }} deps
 *   `skipFile`: files that are not part of the review.
 * @returns {{ reason: string, codes: string[] }|null}
 */
function findValueUse(ts, refs, { readText, skipFile = () => false }) {
  /** @type {Map<string, any>} */
  const parsed = new Map();
  for (const { file, start } of refs) {
    if (skipFile(file)) continue;
    if (!parsed.has(file)) {
      const text = readText(file);
      parsed.set(file, typeof text === 'string' ? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true) : null);
    }
    const sf = parsed.get(file);
    if (!sf || start == null) return { reason: 'a use of it could not be read', codes: [CALLER_CODES.QUERY_FAILED] };
    if (handsOn(ts, nodeAt(sf, start))) return { reason: 'referenced-as-value', codes: [CALLER_CODES.REFERENCED_AS_VALUE] };
  }
  return null;
}

module.exports = { findValueUse };
