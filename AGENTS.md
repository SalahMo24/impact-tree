# Impact Tree: agent index

Impact Tree is a VS Code/Cursor extension, CLI and MCP server for a human reviewing a pull request:
for each changed function it lists the callers and walks impact paths up to entry points
(TypeScript/JS, Go, Python, Java, C#). Plain CommonJS JavaScript, typed with JSDoc.

Mechanical work is a command, not something to do by hand: checks, test runs, oracle runs, the
UI driver, worktree setup and PR links all live in [docs/agents/commands.md](docs/agents/commands.md).

**This repository is public.** Keep secrets, personal details, local paths, machine identifiers
and names of local test repositories out of tracked files, commit messages, issues, PRs and
comments. Use placeholders such as `<clone>` and redact logs and screenshots before sharing.

**Never run heavy local checks in parallel.** Run only one at a time across all worktrees and
agents sharing a machine. This includes full and quick test suites, baseline comparisons, oracles,
builds and checks triggered by Git hooks. Wait for the running command to exit before starting
another or retrying it. A tool timeout does not mean the command stopped.

Read the file that matches what you are about to do:

| When you… | Read |
|---|---|
| run a check, a test, an oracle, the UI driver, or open a PR | [docs/agents/commands.md](docs/agents/commands.md) |
| look for where something lives in the code | [docs/agents/repo-map.md](docs/agents/repo-map.md) |
| need the test repositories, language tools or editor logs | `npm run -s local-notes` (machine-specific notes, kept outside the repository) |
| plan a task, brief a subagent, or decide what to verify | [docs/agents/working-agreements.md](docs/agents/working-agreements.md) |
| hit something odd in the editor, the driver or the shell | [docs/agents/gotchas.md](docs/agents/gotchas.md) |
| write or review code | [docs/CODING_STYLE.md](docs/CODING_STYLE.md) |
| work on a language's analysis | [docs/MULTI_LANGUAGE_PLAN.md](docs/MULTI_LANGUAGE_PLAN.md) |

Run `npm run setup` first in a new worktree.

**Markdown-only changes:** Do not run local test suites. Verify that the entire change contains
only Markdown files, then run `git diff --check origin/main` and `npm run -s check:public -- origin/main`.
Use `--no-verify` on commit and push to skip the heavy hooks and mention this in your report.
For other changes, run `npm run check` before reporting the task done.
