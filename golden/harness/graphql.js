// @ts-check
'use strict';
// A small GraphQL engine: enough of the language to answer any query a client of the scripted
// GitHub (github.js) may write, so a scenario never depends on how the system words its queries.
// Objects are plain values with `__typename`; a field may be a function of its arguments.
// Asking for a field an object does not have is an error, as on GitHub.

/**
 * @typedef {{ name: string, alias: string, args: Record<string, any>, sel: Selection[]|null }} Field
 * @typedef {Field | { on: string|null, sel: Selection[] } | { spread: string }} Selection
 */

/** An error GitHub reports in `errors`, with its `type`. */
class GraphQLFailure extends Error {
  /** @param {string} message @param {string} [type] */
  constructor(message, type) { super(message); this.type = type; }
}

/** @param {string} source @returns {string[]} */
const tokens = (source) => source.replace(/#[^\n]*/g, '').match(/\.\.\.|"(?:\\.|[^"\\])*"|[A-Za-z_]\w*|-?\d+(?:\.\d+)?|[{}()[\]:!=$@|]/g) || [];

/**
 * @param {string} source
 * @returns {{ kind: string, sel: Selection[], fragments: Record<string, Selection[]> }}
 */
function parse(source) {
  const t = tokens(source);
  let i = 0;
  const eat = (/** @type {string} */ want) => { if (t[i] !== want) throw new GraphQLFailure(`Parse error: expected ${want}, got ${t[i]}`); i++; };
  /** @returns {any} */
  const value = () => {
    const x = t[i++];
    if (x === '$') return { $var: t[i++] };
    if (x === '[') { const out = []; while (t[i] !== ']') out.push(value()); i++; return { $list: out }; }
    if (x === '{') { const out = /** @type {any} */ ({}); while (t[i] !== '}') { const k = t[i++]; eat(':'); out[k] = value(); } i++; return { $object: out }; }
    if (x[0] === '"') return JSON.parse(x);
    if (/^-?\d/.test(x)) return Number(x);
    return x === 'true' ? true : x === 'false' ? false : x === 'null' ? null : x;   // else an enum word
  };
  /** @returns {Selection[]} */
  const selection = () => {
    /** @type {Selection[]} */
    const out = [];
    eat('{');
    while (t[i] !== '}') {
      if (t[i] === '...') {
        i++;
        if (t[i] === 'on') { const on = t[i + 1]; i += 2; out.push({ on, sel: selection() }); } else if (t[i] === '{') out.push({ on: null, sel: selection() });
        else out.push({ spread: t[i++] });
        continue;
      }
      let name = t[i++];
      const alias = name;
      if (t[i] === ':') { i++; name = t[i++]; }
      /** @type {Record<string, any>} */
      const args = {};
      if (t[i] === '(') { i++; while (t[i] !== ')') { const k = t[i++]; eat(':'); args[k] = value(); } i++; }
      out.push({ name, alias, args, sel: t[i] === '{' ? selection() : null });
    }
    i++;
    return out;
  };
  let kind = 'query';
  /** @type {Selection[]} */
  let sel = [];
  /** @type {Record<string, Selection[]>} */
  const fragments = {};
  while (i < t.length) {
    if (t[i] === '{') { sel = selection(); continue; }
    const word = t[i++];
    const name = t[i];
    while (t[i] !== '{') i++;     // the name, the variable declarations, a fragment's type
    if (word === 'fragment') fragments[name] = selection(); else { kind = word; sel = selection(); }
  }
  return { kind, sel, fragments };
}

/** Every field name a request selects. @param {ReturnType<typeof parse>} request @returns {Set<string>} */
function fieldsOf(request) {
  const out = new Set();
  const walk = (/** @type {Selection[]} */ sel) => {
    for (const s of sel) { if ('name' in s) out.add(s.name); if ('sel' in s && s.sel) walk(s.sel); }
  };
  walk(request.sel);
  Object.values(request.fragments).forEach(walk);
  return out;
}

/**
 * @param {ReturnType<typeof parse>} request
 * @param {any} root the `Query` or `Mutation` object
 * @param {Record<string, any>} variables
 * @returns {any} the `data` object
 */
function execute(request, root, variables) {
  /** @param {any} v @returns {any} */
  const resolve = (v) => {
    if (!v || typeof v !== 'object') return v;
    if ('$var' in v) return variables[v.$var] ?? null;
    if ('$list' in v) return v.$list.map(resolve);
    return Object.fromEntries(Object.entries(v.$object).map(([k, x]) => [k, resolve(x)]));
  };
  /** @param {any} v @param {Selection[]|null} sel @returns {any} */
  const project = (v, sel) => {
    if (v === null || v === undefined) return null;
    if (Array.isArray(v)) return v.map((x) => project(x, sel));
    if (typeof v !== 'object') return v;
    if (!sel) throw new GraphQLFailure(`Field must have selections (${v.__typename})`);
    /** @type {any} */
    const out = {};
    const into = (/** @type {Selection[]} */ list) => {
      for (const s of list) {
        if ('spread' in s) into(request.fragments[s.spread]);
        else if ('on' in s) { if (s.on === null || s.on === v.__typename) into(s.sel); } else {
          if (!(s.name in v)) throw new GraphQLFailure(`Field '${s.name}' doesn't exist on type '${v.__typename}'`, 'undefinedField');
          const raw = typeof v[s.name] === 'function' ? v[s.name](Object.fromEntries(Object.entries(s.args).map(([k, a]) => [k, resolve(a)]))) : v[s.name];
          out[s.alias] = project(raw, s.sel);
        }
      }
    };
    into(sel);
    return out;
  };
  return project(root, request.sel);
}

/**
 * A connection field over a list: `first`/`after` and `last`, 100 at most, as GitHub pages.
 * @param {string} type @param {any[]} items
 * @returns {(args: { first?: number, last?: number, after?: string|null }) => any}
 */
const connection = (type, items) => ({ first, last, after }) => {
  if (!first && !last) throw new GraphQLFailure(`You must provide a \`first\` or \`last\` value to properly paginate the \`${type}\` connection.`, 'MISSING_PAGINATION_BOUNDARIES');
  if ((first || last || 0) > 100) throw new GraphQLFailure(`Requesting ${first || last} records on the \`${type}\` connection exceeds the \`first\` limit of 100 records.`, 'EXCESSIVE_PAGINATION');
  const from = after ? Number(after.slice(1)) : 0;
  const nodes = last ? items.slice(-last) : items.slice(from, from + (first || 0));
  const end = last ? items.length : from + nodes.length;
  return { __typename: `${type}Connection`, totalCount: items.length, nodes,
    pageInfo: { __typename: 'PageInfo', hasNextPage: end < items.length, endCursor: nodes.length ? `c${end}` : null } };
};

module.exports = { parse, execute, fieldsOf, connection, GraphQLFailure };
