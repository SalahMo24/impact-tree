// @ts-check
'use strict';
// A webview's page, without a browser: parses the HTML the extension set, runs its script under
// the page's own Content-Security-Policy, and lets a scenario read what is visible and press what
// can be pressed. It knows the part of the DOM such a page needs; a page that uses more fails
// loudly in its script, and the part is added here.

const vm = require('node:vm');

const VOID = new Set(['area', 'base', 'br', 'col', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);
/** Elements that can hold part of a word; anything else is drawn apart from what is around it. */
const PROSE = new Set(['b', 'i', 'em', 'strong', 'code', 'sub', 'sup', 'del', 's', 'mark', 'small', 'ins']);
/** @type {Record<string, string>} */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (/** @type {string} */ s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? all));

class Target {
  constructor() { /** @type {Map<string, Function[]>} */ this.listeners = new Map(); }
  /** @param {string} type @param {Function} fn */
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  /** @param {any} event */
  fire(event) { for (const fn of this.listeners.get(event.type) || []) fn.call(this, event); }
}

class Element extends Target {
  /** @param {string} tag @param {Element|null} parent */
  constructor(tag, parent) {
    super();
    this.tag = tag; this.parentElement = parent;
    /** @type {Map<string, string>} */ this.attrs = new Map();
    /** @type {Array<Element|string>} */ this.nodes = [];
    /** @type {string|null} */ this.typed = null;
    /** @type {boolean|null} */ this.ticked = null;
  }
  get tagName() { return this.tag.toUpperCase(); }
  get children() { return /** @type {Element[]} */ (this.nodes.filter((n) => typeof n !== 'string')); }
  get id() { return this.attrs.get('id') || ''; }
  get dataset() { return Object.fromEntries([...this.attrs].filter(([k]) => k.startsWith('data-')).map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase()), v])); }
  getAttribute(/** @type {string} */ n) { return this.attrs.get(n) ?? null; }
  hasAttribute(/** @type {string} */ n) { return this.attrs.has(n); }
  setAttribute(/** @type {string} */ n, /** @type {any} */ v) { this.attrs.set(n, String(v)); }
  removeAttribute(/** @type {string} */ n) { this.attrs.delete(n); }
  get hidden() { return this.attrs.has('hidden'); } set hidden(v) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get disabled() { return this.attrs.has('disabled'); } set disabled(v) { if (v) this.attrs.set('disabled', ''); else this.attrs.delete('disabled'); }
  /** @returns {string} */
  get textContent() { return this.nodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join(''); }
  set textContent(v) { this.nodes = [String(v)]; }
  get value() {
    if (this.typed !== null) return this.typed;
    if (this.tag === 'textarea') return this.textContent;
    if (this.tag === 'select') { const o = this.querySelectorAll('option'); return (o.find((x) => x.attrs.has('selected')) || o[0])?.getAttribute('value') ?? ''; }
    return this.attrs.get('value') || '';
  }
  set value(v) { this.typed = String(v); }
  get checked() { return this.ticked ?? this.attrs.has('checked'); } set checked(v) { this.ticked = !!v; }
  /** @param {string} selector */
  matches(selector) { return selector.split(',').some((s) => matchesChain(this, s.trim().split(/\s+/))); }
  /** @param {string} selector @returns {Element|null} */
  closest(selector) { return this.matches(selector) ? this : this.parentElement ? this.parentElement.closest(selector) : null; }
  /** @param {string} selector @returns {Element[]} */
  querySelectorAll(selector) { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  /** @param {string} selector */
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

/** @param {Element} el @param {string[]} chain a selector's compounds, outermost first @returns {boolean} */
function matchesChain(el, chain) {
  const compound = chain[chain.length - 1];
  const parts = compound.match(/^[\w*-]+|#[\w-]+|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) || [];
  if (parts.join('') !== compound) throw new Error(`page harness: unsupported selector ${compound}`);
  const own = parts.every((p) => (p[0] === '#' ? el.id === p.slice(1) : p[0] === '.' ? (el.attrs.get('class') || '').split(/\s+/).includes(p.slice(1))
    : p[0] === '[' ? (() => { const m = /** @type {RegExpExecArray} */ (/^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(p)); return el.attrs.has(m[1]) && (m[2] === undefined || el.attrs.get(m[1]) === m[2]); })()
      : p === '*' || el.tag === p));
  if (!own || chain.length === 1) return own;
  for (let up = el.parentElement; up; up = up.parentElement) if (matchesChain(up, chain.slice(0, -1))) return true;
  return false;
}

/** @param {string} html @returns {Element} */
function parseHtml(html) {
  const root = new Element('#root', null);
  let at = root;
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+|<)/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[4] !== undefined) { at.nodes.push(decode(m[4])); continue; }
    if (m[1]) { for (let e = /** @type {Element|null} */ (at); e; e = e.parentElement) if (e.tag === m[1].toLowerCase()) { at = e.parentElement || root; break; } continue; }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    const el = new Element(tag, at);
    for (const a of m[3].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) el.attrs.set(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
    at.nodes.push(el);
    if (VOID.has(tag)) continue;
    if (!RAW.has(tag)) { at = el; continue; }
    const end = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
    const text = html.slice(re.lastIndex, end);
    el.nodes.push(tag === 'textarea' || tag === 'title' ? decode(text) : text);
    re.lastIndex = html.indexOf('>', end) + 1;
  }
  return root;
}

const squash = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
/** @param {Element} el whether it is drawn: nothing around it is hidden or folded */
function visible(el) {
  for (let e = /** @type {Element|null} */ (el); e; e = e.parentElement) {
    if (e.hidden || ['script', 'style', 'head', 'title'].includes(e.tag)) return false;
    const up = e.parentElement;
    if (up && up.tag === 'details' && !up.attrs.has('open') && !(e.tag === 'summary' && up.children[0] === e)) return false;
  }
  return true;
}
/** @param {Element} el @returns {string} */
const visibleText = (el) => {
  if (!visible(el)) return '';
  if (el.tag === 'textarea' || el.tag === 'select') return '';
  if (el.tag === 'br') return '\n';
  const text = el.nodes.map((n) => (typeof n === 'string' ? n : visibleText(n))).join('');
  return PROSE.has(el.tag) ? text : ` ${text} `;
};

/**
 * Loads a page.
 * @param {string} html
 * @param {{ post: (message: any) => void, state: { value: any }, openLink: (url: string) => void }} host
 *   `state` outlives the page (the webview's setState/getState).
 */
function openPage(html, { post, state, openLink }) {
  const root = parseHtml(html);
  const document = new Target();
  const window = new Target();
  const csp = root.querySelectorAll('meta').find((m) => (m.getAttribute('http-equiv') || '').toLowerCase() === 'content-security-policy');
  const policy = csp ? csp.getAttribute('content') || '' : '';
  Object.assign(document, { querySelector: root.querySelector.bind(root), querySelectorAll: root.querySelectorAll.bind(root),
    getElementById: (/** @type {string} */ id) => root.querySelector(`#${id}`), body: root.querySelector('body') });
  /** An event at an element, then at everything around it. @param {Element} target @param {string} type @returns {boolean} whether its default was prevented */
  const dispatch = (target, type) => {
    const event = { type, target, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (let e = /** @type {Element|null} */ (target); e; e = e.parentElement) e.fire(event);
    document.fire(event);
    window.fire(event);
    return event.defaultPrevented;
  };
  const sandbox = vm.createContext({ document, window, Element, HTMLElement: Element, console, JSON,
    addEventListener: window.addEventListener.bind(window),
    acquireVsCodeApi: () => ({ postMessage: (/** @type {any} */ m) => post(JSON.parse(JSON.stringify(m))), getState: () => state.value, setState: (/** @type {any} */ s) => { state.value = s; return s; } }) });
  for (const script of root.querySelectorAll('script')) {
    const allowed = /script-src[^;]*/.exec(policy);
    if (!allowed || !allowed[0].includes(`'nonce-${script.getAttribute('nonce')}'`)) continue;   // the browser would refuse it
    vm.runInContext(script.textContent, sandbox);
  }

  const shown = (/** @type {string} */ selector) => root.querySelectorAll(selector).filter(visible);
  const nameOf = (/** @type {Element} */ el) => squash(el.getAttribute('aria-label') || el.getAttribute('placeholder') || (el.tag === 'select' ? '' : el.textContent));
  const boxOf = (/** @type {Element} */ label) => label.querySelectorAll('input').find((i) => i.getAttribute('type') === 'checkbox');
  /** The control a person would press for these words: its whole name, else the one that holds them. @param {string} words */
  const find = (words) => {
    const all = shown('button, a, label, summary, textarea, select');
    return all.find((e) => nameOf(e) === words) || all.find((e) => nameOf(e).includes(words)) || null;
  };
  return {
    /** What the page shows. */
    read() {
      /** @type {Record<string, 'enabled'|'disabled'>} */
      const buttons = {};
      for (const b of shown('button')) buttons[nameOf(b)] = b.disabled ? 'disabled' : 'enabled';
      return {
        text: squash(visibleText(root)), buttons,
        links: Object.fromEntries(shown('a').map((a) => [nameOf(a), a.getAttribute('href')])),
        images: shown('img').map((i) => i.getAttribute('src')),
        choices: Object.fromEntries(shown('select').map((s) => [nameOf(s), s.querySelectorAll('option').map((o) => squash(o.textContent))])),
        boxes: shown('textarea').map((t) => t.value),
      };
    },
    /** @param {string} words @returns {string|null} why it could not be pressed, null when it was */
    click(words) {
      const el = find(words);
      if (!el) return `no "${words}" on the page`;
      if (el.disabled) return `"${words}" is disabled`;
      const box = el.tag === 'label' ? boxOf(el) : null;
      if (box) { box.checked = !box.checked; dispatch(box, 'click'); dispatch(box, 'change'); return null; }
      if (el.tag === 'summary' && el.parentElement) { if (el.parentElement.attrs.has('open')) el.parentElement.attrs.delete('open'); else el.parentElement.attrs.set('open', ''); return null; }
      const href = el.getAttribute('href');
      if (!dispatch(el, 'click') && el.tag === 'a' && href && /^https?:/.test(href)) openLink(href);
      return null;
    },
    /** @param {string} text @returns {string|null} */
    type(text) {
      const box = shown('textarea')[0];
      if (!box) return 'no text box on the page';
      box.value = text;
      dispatch(box, 'input');
      return null;
    },
    /** @param {string} words the option's @returns {string|null} */
    choose(words) {
      for (const s of shown('select')) {
        const o = s.querySelectorAll('option').find((x) => squash(x.textContent) === words);
        if (o) { s.value = o.getAttribute('value') ?? words; dispatch(s, 'change'); return null; }
      }
      return `no choice "${words}" on the page`;
    },
    /** A message from the extension. @param {any} data */
    receive(data) { window.fire({ type: 'message', data }); },
  };
}

module.exports = { openPage };
