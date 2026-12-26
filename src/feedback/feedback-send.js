// @ts-check
'use strict';
const { realClock } = require('../engine/clock');
// "Send feedback" (docs/UX_PLAN.md F3): turns the drafts into a round file, takes the
// round's snapshot and makes it the checkpoint, hands the round to an agent, and offers
// once per repository to point AGENTS.md / CLAUDE.md at the feedback folder.
//
// Order matters for trust: the snapshot is taken first and the file is written second, so
// a failure leaves the drafts untouched and nothing half-sent (a snapshot whose file could
// not be written is removed again).
//
// The file is what makes a round saved. From then on nothing that fails may stop the rest or
// look like a failed send, which would invite sending the round again: each later step reports
// its own failure as a warning. The drafts that were sent, and only those, go first; what was
// written or changed during the save stays for the next round. The hand-off comes after the
// bookkeeping: if the agent cannot be started, the round is still saved and the message says so.

const fs = require('fs');
const path = require('path');
const { renderRound, promptFor } = require('./feedback-file');
const { writeRound, listRounds } = require('./feedback-files-io');
const { nextRoundNumber } = require('./feedback-file');
const { choicesFor, handOff, onPath, isCursor, CHAT_COMMAND, CLAUDE_EXTENSION_ID } = require('../agent/agent-handoff');
const { withPointer, targetsFor } = require('../agent/agent-pointer');
const { readSentRounds, withSentRound, summaryOf, ROUNDS_KEY } = require('./feedback-round-model');
const { modeLabel } = require('../engine/mode-labels');

const POINTER_KEY = 'impactTree.agentPointer';

/** @param {unknown} e */
const errorText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * @typedef {{ id: string, file: string, line: number|null, endLine?: number, symbol: string|null,
 *   caller: { label: string, file: string, line: number }|null, quote: string,
 *   body: string, createdAtMs: number }} FeedbackItem
 * @typedef {{
 *   drafts: Pick<ReturnType<typeof import('./feedback-drafts').createFeedbackDrafts>, 'list' | 'retire'>,
 *   getSnapshotStore: () => any,
 *   session: any,
 *   workspaceState: { get: (k: string) => any, update: (k: string, v: any) => PromiseLike<void> },
 *   log: (m: string) => void,
 *   afterSend?: () => void,
 *   now?: () => number,
 *   telemetry?: { event: (name: string, props?: Record<string, unknown>) => void },
 * }} SendDeps
 * `now` dates the round, in epoch milliseconds; omitted: Date.now.
 */

/**
 * Creates the command handler. One send runs at a time; a second press while one is
 * running is refused with a message.
 * @param {any} vscode
 * @param {SendDeps} deps
 * @returns {(opts?: { ask?: boolean }) => Promise<void>}
 */
function createSendFeedback(vscode, deps) {
  let running = false;
  let pointerAskedThisSession = false;
  return async ({ ask = false } = {}) => {
    if (running) { vscode.window.showInformationMessage('Impact Tree: feedback is already being sent.'); return; }
    running = true;
    try {
      await send(vscode, deps, { ask, pointerAsked: () => pointerAskedThisSession, markPointerAsked: () => { pointerAskedThisSession = true; } });
    } finally {
      running = false;
    }
  };
}

/**
 * @param {any} vscode
 * @param {SendDeps} deps
 * @param {{ ask: boolean, pointerAsked: () => boolean, markPointerAsked: () => void }} o
 */
async function send(vscode, deps, o) {
  const { drafts, session, log, now = realClock.now } = deps;
  if (!drafts.list().length) { vscode.window.showInformationMessage('Impact Tree: there is no feedback to send. Add feedback on a change first.'); return; }

  const choice = await chooseAgent(vscode, o.ask);
  if (!choice) return;

  // What is sent, and the review it is about, are read together after the picker, which can
  // stay open for long. `items` is this round from here on; the store may move on.
  const items = drafts.list();
  if (!items.length) { vscode.window.showInformationMessage('Impact Tree: there is no feedback left to send.'); return; }
  let repo;
  try { repo = session.repoRoot(); } catch { vscode.window.showWarningMessage('Impact Tree: open a repository folder to send feedback.'); return; }
  const analysisId = session.getAnalysisId();
  const store = deps.getSnapshotStore();
  const result = session.state && session.state.result;
  const source = session.state && session.state.source;
  const reviewed = reviewedLabel(source, (result && result.mode) || vscode.workspace.getConfiguration('impactTree').get('mode', 'pr'));
  const { makeGit } = require('../engine/git');
  const branch = makeGit(repo).tryRaw(['symbolic-ref', '--quiet', '--short', 'HEAD']);

  /** @type {{ round: number, relPath: string, absPath: string, checkpointSha: string|null }} */
  let sent;
  try {
    sent = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Saving feedback…' },
      () => saveRound({ repo, store, items, branch: branch ? branch.trim() : null, reviewed, now }));
  } catch (e) {
    log(`feedback: send failed: ${errorText(e)}`);
    vscode.window.showErrorMessage(`Impact Tree: the feedback was not sent (${errorText(e)}). Your drafts are kept.`);
    return;
  }

  // The round exists now: retire its drafts, remember it, make its snapshot the checkpoint.
  /** @type {string[]} What the reviewer must know went wrong after the save, as sentences. */
  const warnings = [];
  const retired = await drafts.retire(items);
  if (!retired.ok || retired.warning) warnings.push('The sent drafts could not be removed from storage, so they may come back when this window is reopened; delete them then.');
  const { checkpointSha } = sent;
  if (checkpointSha) {
    session.setCheckpoint(checkpointSha);
    const stored = readSentRounds(deps.workspaceState.get(ROUNDS_KEY)).rounds;
    try {
      await deps.workspaceState.update(ROUNDS_KEY, withSentRound(stored, {
        round: sent.round, relPath: sent.relPath, checkpointSha, sentAtMs: now(),
        items: items.map((i) => ({ id: i.id, file: i.file, line: i.line, ...(i.endLine === undefined ? {} : { endLine: i.endLine }), symbol: i.symbol, summary: summaryOf(i.body) })),
      }));
      await deps.workspaceState.update('impactTree.checkpoint', checkpointSha);
    } catch (e) {
      log(`feedback: storing round ${sent.round} failed: ${errorText(e)}`);
      warnings.push('The round and its checkpoint could not be stored, so they may be forgotten when this window is reopened.');
    }
  }

  let handedOff;
  let handOffOk = true;
  try {
    handedOff = await handOff(vscode, choice.id, { prompt: promptFor({ relPath: sent.relPath }), repoRoot: repo });
  } catch (e) {
    log(`feedback: hand-off to ${choice.id} failed: ${errorText(e)}`);
    handedOff = `It could not be sent to ${choice.label} (${errorText(e)}); the file is saved.`;
    handOffOk = false;
  }
  if (deps.telemetry) deps.telemetry.event('feedback.sent', { agent: choice.id, items: items.length, round: sent.round, ok: handOffOk });
  const checkpointText = checkpointSha
    ? ' Checkpoint set, so the next review shows only what changed since.'
    : ' No checkpoint was recorded (this window has no storage folder), so the next review cannot show what changed since.';
  // Not awaited: the message stays up while the view switches; showSent handles its own errors.
  void showSent(vscode, [`Feedback round ${sent.round} saved to ${sent.relPath}. ${handedOff}${checkpointText}`, ...warnings].join(' '), sent.absPath, { warn: warnings.length > 0, log });

  // A checked-out pull request is left too: the agent works on the same files on disk, and
  // what it changes is seen against the round's snapshot. Picking the pull request again
  // reviews it against its base. A review started since the send began is not replaced.
  const shownNow = session.state && session.state.source;
  if (checkpointSha && session.isCurrentAnalysis(analysisId) && (!shownNow || shownNow.kind === 'local' || shownNow.kind === 'checkout')) {
    try {
      await vscode.workspace.getConfiguration('impactTree').update('mode', 'checkpoint', vscode.ConfigurationTarget.Workspace);
      await session.refresh('checkpoint');
    } catch (e) {
      log(`feedback: showing the changes since round ${sent.round} failed: ${errorText(e)}`);
      vscode.window.showWarningMessage(`Impact Tree: feedback round ${sent.round} is saved, but the view could not switch to "Since checkpoint" (${errorText(e)}).`);
    }
  }
  if (deps.afterSend) deps.afterSend();
  await offerPointer(vscode, deps, repo, o);
}

/**
 * What the round file says was reviewed: the mode, or the pull request checked out.
 * @param {any} source The session's source.
 * @param {string} mode
 * @returns {string}
 */
function reviewedLabel(source, mode) {
  if (source && source.kind === 'checkout' && source.pr && Number.isSafeInteger(source.pr.number)) {
    return `Pull request #${source.pr.number} (checked out)`;
  }
  return modeLabel(mode);
}

/**
 * Snapshot, then file. A snapshot whose file could not be written is removed again.
 * @param {{ repo: string, store: any, items: readonly FeedbackItem[], branch: string|null, reviewed: string, now?: () => number }} o
 *   `now` dates the round, in epoch milliseconds; omitted: Date.now.
 */
async function saveRound({ repo, store, items, branch, reviewed, now = realClock.now }) {
  const { files } = await listRounds(repo);
  const expected = nextRoundNumber(files.map((f) => f.name));
  const record = store ? await store.take({ round: expected }) : null;
  const sentAtMs = now();
  try {
    const written = await writeRound({
      repoRoot: repo, now: sentAtMs,
      render: (round) => renderRound({ round, sentAtMs, branch, modeLabel: reviewed, checkpointSha: record ? record.sha : null, items }),
    });
    return { ...written, checkpointSha: record ? record.sha : null };
  } catch (e) {
    if (record) await store.remove(record.id).catch(() => {});
    throw e;
  }
}

/**
 * The agent from the `impactTree.agent` setting, or the picker when it is `ask` or `ask`
 * is forced. A pick from the picker is remembered in the user's settings.
 * @param {any} vscode
 * @param {boolean} forceAsk
 * @param {{ title?: string, exclude?: string[] }} [opts] `title`: the picker's title. `exclude`: choices that make no
 *   sense for this caller (a saved setting naming one of them is ignored and the picker shows).
 * @returns {Promise<{ id: import('../agent/agent-handoff').AgentChoiceId, label: string }|null>}
 */
async function chooseAgent(vscode, forceAsk, { title = 'Impact Tree: Send feedback to…', exclude = [] } = {}) {
  const cfg = vscode.workspace.getConfiguration('impactTree');
  const choices = (await availableChoices(vscode)).filter((c) => !exclude.includes(c.id));
  const saved = cfg.get('agent', 'ask');
  const preset = choices.find((c) => c.id === saved);
  if (!forceAsk && preset) return preset;
  const pick = await vscode.window.showQuickPick(
    choices.map((c) => ({ label: c.label, description: c.description, id: c.id })),
    { title, placeHolder: 'Remembered for next time; change it with "Impact Tree: Choose my agent…"' });
  if (!pick) return null;
  await cfg.update('agent', pick.id, vscode.ConfigurationTarget.Global);
  return { id: pick.id, label: pick.label };
}

/**
 * The agents this editor can hand a prompt to, in the order the pickers show them.
 * @param {any} vscode
 * @returns {Promise<Array<{ id: import('../agent/agent-handoff').AgentChoiceId, label: string, description?: string }>>}
 */
async function availableChoices(vscode) {
  const chatAvailable = (await vscode.commands.getCommands(true)).includes(CHAT_COMMAND);
  return choicesFor({ cliFound: (exe) => onPath(exe, { pathEnv: process.env.PATH, platform: process.platform }), chatAvailable,
    claudeExtension: Boolean(vscode.extensions && vscode.extensions.getExtension(CLAUDE_EXTENSION_ID)), inCursor: isCursor(vscode.env && vscode.env.appName) });
}

/** The switch's id for "no fixed agent": the setting's `ask`. */
const ASK_EACH_TIME = 'ask';

/**
 * How "Choose my agent…" names each route: the agent it belongs to (the picker's group) and
 * how the prompt reaches it. The editor chat is Cursor's in Cursor, Copilot's elsewhere.
 * @param {string} id @param {boolean} inCursor
 * @returns {{ agent: string, label: string, name: string }}
 */
function routeOf(id, inCursor) {
  switch (id) {
    case 'claude': return { agent: 'Claude Code', label: '$(terminal) In a terminal', name: 'Claude Code in a terminal' };
    case 'claude-vscode': return { agent: 'Claude Code', label: '$(window) In the Claude Code panel', name: "Claude Code's panel" };
    case 'codex': return { agent: 'Codex', label: '$(terminal) In a terminal', name: 'Codex in a terminal' };
    case 'cursor-chat': return { agent: 'Cursor', label: '$(link-external) Cursor chat', name: 'Cursor chat' };
    case 'chat': return inCursor
      ? { agent: 'Cursor', label: '$(comment-discussion) Editor chat', name: "Cursor's editor chat" }
      : { agent: 'Copilot', label: '$(comment-discussion) Copilot chat', name: 'Copilot chat' };
    case 'clipboard': return { agent: 'No agent', label: '$(copy) Copy the prompt', name: 'Copy prompt' };
    default: return { agent: 'No agent', label: '$(question) Ask each time', name: 'Ask each time' };
  }
}

/** The picker's groups, in order. */
const AGENT_GROUPS = Object.freeze(['Claude Code', 'Codex', 'Cursor', 'Copilot', 'No agent']);

/**
 * "Choose my agent…" (also the agent button on the reviewed row): always shows the picker,
 * grouped by agent with how the prompt reaches it under each, the current route marked, and
 * saves the pick in the user's `impactTree.agent` setting. "Analyse with my agent" and "Send
 * feedback" then use it; "Ask each time" makes them ask. "Only save the feedback file" is not
 * offered: it reviews nothing (it stays available in the setting and in "Send feedback to…").
 * @param {any} vscode
 * @returns {Promise<string|null>} The id saved, or null when the picker was dismissed.
 */
async function chooseReviewAgent(vscode) {
  const cfg = vscode.workspace.getConfiguration('impactTree');
  const saved = cfg.get('agent', ASK_EACH_TIME);
  const inCursor = isCursor(vscode.env && vscode.env.appName);
  const choices = [...(await availableChoices(vscode)).filter((c) => c.id !== 'save'),
    { id: ASK_EACH_TIME, label: 'Ask each time', description: 'pick an agent on every hand-off' }];
  const separator = (vscode.QuickPickItemKind && vscode.QuickPickItemKind.Separator) || -1;
  /** @type {any[]} */
  const items = [];
  for (const group of AGENT_GROUPS) {
    const mine = choices.filter((c) => routeOf(c.id, inCursor).agent === group);
    if (!mine.length) continue;
    items.push({ label: group, kind: separator });
    for (const c of mine) {
      items.push({ label: routeOf(c.id, inCursor).label, id: c.id,
        description: c.id === saved ? `${c.description ? `${c.description} · ` : ''}current` : c.description });
    }
  }
  // A saved agent this editor cannot reach (its CLI is gone) is still named, so the reviewer sees why it is not used.
  const unreachable = saved !== ASK_EACH_TIME && saved !== 'save' && !choices.some((c) => c.id === saved);
  const pick = await vscode.window.showQuickPick(items, {
    title: 'Impact Tree: Choose the agent that reviews with you',
    placeHolder: unreachable ? `"${saved}" is saved but not available here; choose another` : cfg.get('cardsAndAgent', false) ? 'Used by "Analyse with my agent" and "Send feedback"' : 'Used by "Send feedback"',
  });
  if (!pick || !pick.id) return null;
  await cfg.update('agent', pick.id, vscode.ConfigurationTarget.Global);
  vscode.window.showInformationMessage(pick.id === ASK_EACH_TIME
    ? 'Impact Tree: you will be asked which agent to use each time.'
    : pick.id === 'clipboard'
      ? 'Impact Tree: no agent is started; prompts are copied to the clipboard to paste into any agent.'
      : `Impact Tree: ${routeOf(pick.id, inCursor).name} now reviews with you.`);
  return pick.id;
}

/** @param {any} vscode @param {string} message @param {string} absPath @param {{ warn: boolean, log: (m: string) => void }} o */
async function showSent(vscode, message, absPath, { warn, log }) {
  try {
    const text = `Impact Tree: ${message}`;
    const open = await (warn ? vscode.window.showWarningMessage(text, 'Open file') : vscode.window.showInformationMessage(text, 'Open file'));
    if (open === 'Open file') await vscode.window.showTextDocument(vscode.Uri.file(absPath));
  } catch (e) {
    log(`feedback: showing the sent message failed: ${errorText(e)}`);
  }
}

/**
 * Once per repository: offer the AGENTS.md / CLAUDE.md line. "Not now" asks again in a later
 * window; "Never" and "Add" are remembered for the workspace.
 * @param {any} vscode @param {SendDeps} deps @param {string} repo
 * @param {{ pointerAsked: () => boolean, markPointerAsked: () => void }} o
 */
async function offerPointer(vscode, deps, repo, o) {
  if (o.pointerAsked() || deps.workspaceState.get(POINTER_KEY) !== undefined) return;
  o.markPointerAsked();
  const exists = Object.fromEntries(['AGENTS.md', 'CLAUDE.md'].map((f) => [f, fs.existsSync(path.join(repo, f))]));
  const targets = targetsFor(exists);
  const pick = await vscode.window.showInformationMessage(
    `Point your agents at Impact Tree feedback? This adds one line to ${targets.join(' and ')} so any agent reads open feedback files on its own.`,
    'Add the line', 'Not now', 'Never for this repo');
  if (pick === 'Never for this repo') { await deps.workspaceState.update(POINTER_KEY, 'never'); return; }
  if (pick !== 'Add the line') return;
  try {
    for (const name of targets) {
      const abs = path.join(repo, name);
      const next = withPointer(fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null);
      if (next !== null) fs.writeFileSync(abs, next);
    }
    await deps.workspaceState.update(POINTER_KEY, 'added');
    vscode.window.showInformationMessage(`Impact Tree: added the feedback line to ${targets.join(' and ')}.`);
  } catch (e) {
    deps.log(`feedback: writing the agent pointer failed: ${errorText(e)}`);
    vscode.window.showErrorMessage(`Impact Tree: could not update ${targets.join(' / ')} (${errorText(e)}).`);
  }
}

module.exports = { chooseAgent, chooseReviewAgent, createSendFeedback, saveRound, reviewedLabel, POINTER_KEY };
