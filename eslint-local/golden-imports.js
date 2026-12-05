'use strict';
// ESLint rule for golden/ (docs/GOLDEN_TESTS_PLAN.md, rule 1 of the golden-tests skill): a golden
// test drives the system only through its public entry points, so it imports nothing of the
// system. Allowed: node's built-in modules and relative paths that stay inside golden/. Refused:
// any other module (src/, test/, packages), a require whose argument is not a string literal,
// require.resolve, createRequire, import(), the `module` built-in, and require.cache. The system
// itself is started as a process (golden/harness/system.js names the file to start).

const path = require('path');
const { builtinModules } = require('module');

// node:test and other prefix-only built-ins are not in builtinModules.
const BUILTINS = new Set([...builtinModules.filter((m) => m !== 'module').flatMap((m) => [m, `node:${m}`]), 'node:test', 'node:test/reporters', 'node:sea', 'node:sqlite']);

/** @type {import('eslint').Rule.RuleModule} */
module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Golden tests import nothing but node built-ins and golden/ itself' },
    schema: [],
    messages: {
      outside: 'golden tests may not import {{what}}: drive the system through its public entry point (golden/harness)',
      dynamic: 'golden tests may only require a string literal',
      banned: 'golden tests may not use {{what}}',
    },
  },
  create(context) {
    const filename = context.filename || context.getFilename();
    const goldenRoot = path.resolve(path.dirname(__dirname), 'golden');
    /** @param {any} node @param {string} spec */
    const check = (node, spec) => {
      if (BUILTINS.has(spec)) return;
      if (spec.startsWith('.')) {
        const target = path.resolve(path.dirname(filename), spec);
        if (target === goldenRoot || target.startsWith(goldenRoot + path.sep)) return;
      }
      context.report({ node, messageId: 'outside', data: { what: spec } });
    };
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'Identifier' && callee.name === 'require') {
          const arg = node.arguments[0];
          if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'string') context.report({ node, messageId: 'dynamic' });
          else check(node, arg.value);
        }
        if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'require') {
          context.report({ node, messageId: 'banned', data: { what: 'require.resolve' } });
        }
        if (callee.type === 'Identifier' && callee.name === 'createRequire') context.report({ node, messageId: 'banned', data: { what: 'createRequire' } });
      },
      ImportExpression(node) { context.report({ node, messageId: 'banned', data: { what: 'import()' } }); },
      MemberExpression(node) {
        if (node.object.type === 'Identifier' && node.object.name === 'require' && node.property.type === 'Identifier' && node.property.name === 'cache') {
          context.report({ node, messageId: 'banned', data: { what: 'require.cache' } });
        }
      },
    };
  },
};
