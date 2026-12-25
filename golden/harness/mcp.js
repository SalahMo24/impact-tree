// @ts-check
'use strict';
// `impact-tree mcp` as an agent runs it: a child process speaking newline-delimited JSON-RPC
// on stdin/stdout (the MCP stdio transport), with a minimal client. Everything the process
// writes is kept for the leak scan.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const { COMMAND, childEnv, privateTmp } = require('./system');

/** Longest wait for one answer. Unit: ms. Covers the first call's analysis of a small repository. Exhaustion: the request rejects. */
const ANSWER_TIMEOUT_MS = 30000;
/** Longest wait for the process to exit after its input closes or a signal. Unit: ms. Exhaustion: killed, and the exit reads as a failure. */
const EXIT_TIMEOUT_MS = 10000;

/** Children still running; killed when the test process exits. */
const live = new Set();
process.on('exit', () => { for (const c of live) c.kill('SIGKILL'); });

/**
 * @typedef {object} McpProcess
 * @property {import('node:child_process').ChildProcess} child
 * @property {(method: string, params?: any) => Promise<any>} request raw JSON-RPC; resolves with the whole message
 * @property {() => Promise<any>} handshake initialize + initialized; resolves with the initialize result
 * @property {any} initResult the initialize result, once handshake resolved
 * @property {(name: string, args: any) => Promise<ToolAnswer>} call
 * @property {() => Promise<Exit>} end closes stdin and waits for the exit
 * @property {(signal: NodeJS.Signals) => Promise<Exit>} signal
 * @property {Promise<Exit>} exited
 * @property {() => string} output everything written to stdout and stderr so far
 */

/** @typedef {{ code: number|null, signal: string|null }} Exit */
/**
 * @typedef {{ isError: boolean, text: string, data: any }} ToolAnswer data: structuredContent
 *   (on an error, the server's `{ error: { code, message } }`, or null when it gave none)
 */

/**
 * @param {string[]} args arguments after `mcp`
 * @param {{ cwd?: string, env?: Record<string, string> }} [opts]
 * @returns {McpProcess}
 */
function startMcp(args, opts = {}) {
  const tmp = privateTmp();
  const child = spawn(COMMAND.file, [...COMMAND.args, 'mcp', ...args], { cwd: opts.cwd || tmp, env: childEnv(tmp, opts.env), stdio: ['pipe', 'pipe', 'pipe'] });
  live.add(child);
  let out = '';
  let buf = '';
  /** @type {Map<number, (m: any) => void>} */
  const waiting = new Map();
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { out += d; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    out += d;
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  /** @type {Promise<Exit>} */
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => {
    live.delete(child);
    fs.rmSync(tmp, { recursive: true, force: true });
    resolve({ code, signal });
  }));
  let next = 1;
  /** @param {string} method @param {any} [params] @returns {Promise<any>} */
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`no answer to ${method} within ${ANSWER_TIMEOUT_MS} ms`)); }, ANSWER_TIMEOUT_MS);
    waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  /** @param {() => void} stop @returns {Promise<Exit>} */
  const waitExit = (stop) => {
    stop();
    const timer = setTimeout(() => child.kill('SIGKILL'), EXIT_TIMEOUT_MS);
    return exited.finally(() => clearTimeout(timer));
  };
  /** @type {McpProcess} */
  const self = {
    child, request, exited, output: () => out, initResult: null,
    handshake: async () => {
      const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'golden', version: '1' } });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      self.initResult = init.result;
      return init.result;
    },
    call: async (name, args) => {
      const m = await request('tools/call', { name, arguments: args });
      if (m.error) return { isError: true, text: String(m.error.message || ''), data: null };
      const r = m.result;
      const text = (r.content || []).map((/** @type {any} */ c) => c.text || '').join('\n');
      return { isError: r.isError === true, text, data: r.structuredContent ?? null };
    },
    end: () => waitExit(() => child.stdin.end()),
    signal: (sig) => waitExit(() => child.kill(sig)),
  };
  return self;
}

/**
 * Runs `impact-tree mcp <args>` to completion with closed input (for --help and refused arguments).
 * @param {string[]} args
 * @returns {Promise<Exit & { output: string }>}
 */
async function runMcpToExit(args) {
  const p = startMcp(args);
  p.child.stdin?.end();
  const timer = setTimeout(() => p.child.kill('SIGKILL'), EXIT_TIMEOUT_MS);
  const exit = await p.exited;
  clearTimeout(timer);
  return { ...exit, output: p.output() };
}

module.exports = { startMcp, runMcpToExit };
