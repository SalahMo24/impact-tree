# Changelog

## Unreleased

- **A comment GitHub refuses after you moved to another pull request is no longer lost.** The error
  said the text was still in the comment box, which had closed. It now names the pull request the
  text was for and offers **Copy my text**: for comments, replies, edits and suggestions.
- **Feedback on several lines keeps its lines.** Drag over the line numbers' edge to comment on a
  range: the draft used to fall back to the first line, in the diff, in **Feedback to send** and in
  the file your agent reads. It now says `file:15-18`, and a change to any of those lines counts
  when the next review tells you whether the code changed.

## 1.2.1 — 2026-12-23

- **A pull request preview recovers from a lost connection to GitHub.** After sleep, or a VPN
  or Wi-Fi change, a request could wait 30 seconds on a dead connection and fail the preview.
  A read that gets no answer for 12 seconds is now sent once more on another connection.
- **Error reports say where and why an analysis failed**: Impact Tree's own stack frames, which
  the editor used to remove, and a reason code from a fixed list. They still never hold an
  error message, or a path outside the extension; the README's telemetry section lists what is sent.

## 1.2.0 — 2026-12-22

- **Cards, the review tab and connecting your agent are now experimental and off by default.**
  Impact Tree focuses on the tree of changes and callers and the review loop around it. Turn
  them back on with `impactTree.cardsAndAgent` and reload the window; stored agent results are
  kept. An agent you connected before needs the setting on to read the review from the editor.
  To remove its connection, turn the setting on and run **Disconnect my agent…**. Feedback
  rounds are unchanged.
- **The review no longer disappears behind a spinner** after its first rows are shown, in a
  local review or a pull request preview.
- **Pull request previews show their first rows sooner**: requests to GitHub that do not depend
  on each other are made together.

## 1.1.0 — 2026-12-08

- **C# is analysed.** In VS Code with Microsoft's C# extension, a C# change lists its callers
  from the Roslyn language server; in the no-checkout preview, the CLI and editors without
  that extension, from a syntax index. Changed methods, constructors, properties, indexers,
  operators and interface members are keyed by their parameter types; signature changes
  include a new **default changed** kind (C# compiles default values into the caller).
  Calls through an interface or an override are listed on the implementing method, labelled
  "through `IFoo`". Impact paths end at controller actions (with their routes), minimal-API
  handlers, gRPC services, hosted services and `Main`. Measured in the editor on 10 merged
  pull requests of an open-source .NET code base: every changed member found, no wrong
  direct caller, and every missed caller on an answer marked incomplete. The README's C#
  section lists what is and is not followed.
- **Next.js and React are followed further.** Layouts, `generate*` functions, middleware and
  server actions are entry points, and an impact path follows a React handler passed as a JSX
  prop, and a function a hook returns, to where its callers use it.
- **A failed caller search needs attention**, in every language. When the search for a
  changed function's callers failed and found none (the language server errored, did not
  answer in time and the editor's one retry gave up or was skipped, or, for C#, gave an empty
  answer while the syntax index sees a call), the row now reads "caller search failed", is
  drawn amber and counts toward "needs attention", so the summary no longer says "nothing
  needs attention" over it. While the retry is still waiting the row stays "callers unknown";
  a retry that answers clears it. Other unknown answers (a function passed as a value, a
  DI-built class, a property, a syntax-only search, a C# override or controller action with
  no call in the repository) stay as they were.
- **C# caller searches no longer time out right after the projects load.** The warm-up could
  be answered while the C# server was still loading its projects, which skipped the patient
  first queries; the first real queries then ran with the short deadline and failed. Now,
  when the C# project load ends (the first load, or a reload after a checkout or a project
  file change), the first caller queries run one at a time with the long deadline again.
- **C# callers are cross-checked with the syntax index.** When the C# projects fail to load
  (for example, `dotnet` is not on PATH or the packages are not restored), the C# server
  still answers from the open file alone, so a method with dozens of callers could read
  "called from 1 place" as a complete answer. Now the direct callers the syntax index finds
  in files the server's answer lacks are added, the answer is marked incomplete with the
  reason, and the review row reads **C# callers incomplete**, with the likely cause in its
  tooltip; every other C# answer of that review is marked incomplete too. Once per
  load, Impact Tree also asks the server for one type of another project, and treats a server
  that does not see it the same way. Calls under `#if`/`#else` and callers in projects outside
  the loaded solution are not counted as missed. A later search asks the server again.
- **Caller searches wait for a loading language server by its answer, not a fixed 60 s.**
  While a server loads its project, one search asks it and the others wait; the moment it
  answers, they all run. Each language's server has its own wait (a stuck Go server no longer
  delays TypeScript, and a TypeScript answer no longer counts as Go being ready), with one
  2-minute limit from the first search of the load. A new analysis joins the wait instead of
  queueing behind the old analysis's search, and no longer loses part of its time to it.
- **The editor no longer stalls while an analysis reads git.** Git runs off the editor's
  thread, and the branch and base file versions are read once per run; the longest freeze
  during an analysis fell from up to about 1.1 s to under 0.4 s.
- **Faster on large reviews.** The TypeScript service checks file versions once per turn
  instead of once per query (about 4 s of a 15 s analysis), the review tab renders once per
  update and only while it is visible, and impact paths detect each declaration's entry once.
- **Fixed:** a TypeScript function used as a value read as a top of the call graph in the
  editor instead of unknown; revealing a new review could fail on a refreshed review row.

## 1.0.6 — 2026-11-17

- **Details shows what you can review** while nothing is reviewed: this branch, a pull
  request, or your agent's edits, what the colours mean, and connecting your agent, each with
  a link that runs it. Nothing reviews by itself; you pick what to review.
- **The README leads with the problem** (the caller a change left behind), what you can
  review, and what your agent adds; the reference follows. It opens with a short GIF of a
  real review: the change that looks fine in the diff, and the callers it left behind.

## 1.0.5 — 2026-11-10

- **Quieter agent notes in the review diff.** A note now flags only what needs a look: it no
  longer ends with "Written by your agent" (the comment's author already says so), the
  engine's sentence is added only when it warns (a caller may break, or the risk is
  unknown), and a change your agent calls "same behaviour, new way" gets no note in the diff.
  It still shows in the tree and in Details.
- **Agents can say which model they are.** `submit_cards` and `submit_callers` take an
  optional `model`, and the hand-off prompt asks for it.
- **Telemetry covers feature use** (anonymous, and off when the editor's telemetry is off):
  the first run of each Impact Tree command in a window, the settings that switch features on
  or off, and, when an agent sends a result, which agent app and model family sent it and
  counts of what it holds. Names come from a fixed list, so nothing your agent writes is sent.
  The README's Telemetry section and `telemetry.json` list everything.

## 1.0.4 — 2026-11-09

- **Faster reviews.** The findings and their callers show as soon as they are resolved; the
  search for the entry points the cards use runs after them instead of before, and no longer
  asks the language server again for callers it has just answered (or just timed out on).
  On a 26-file pull request the result landed in 23–40 s; the callers alone take 3–6 s once
  the server is warm. The repository facts that search reads (about a second on a large
  monorepo) are kept between runs while the files are unchanged, and the log says how long
  the walk took.
- **Previews recover from a lost connection.** A request whose connection failed is sent
  once more, the log names the network error instead of "fetch failed", and once GitHub
  cannot be reached the optional configuration files are not asked for one by one.
- Activation loads half as many files: the Pull Request tab's markdown libraries load when
  the tab first renders.
- **Fixed:** opening a new review in the By card order could fail to reveal the reviewed row
  ("The path argument must be of type string").

## 1.0.3 — 2026-11-04

- **Search pull requests…** (the search button on the Review view, the first row under
  Pull requests, or `Shift+Alt+P`): find an open PR by `#number`, title, or author,
  including PRs in collapsed groups. Recently opened PRs come first. A number that is not in
  the loaded list (closed, merged, or past the first 100) can be looked up on GitHub.
- **Agent button** on the reviewed row: it shows the current agent's icon (Claude Code,
  Codex, Cursor, Copilot, or a clipboard when prompts are only copied) and opens **Choose my
  agent…**. The picker now groups the choices by agent, with how the prompt reaches it
  (terminal, panel, chat, clipboard) under each.
- Changed files are always shown in their folders: **View as tree** / **View as list** and
  the `impactTree.fileListLayout` setting are gone.
- **Show only needs attention** moved from the reviewed row's buttons to its `…` menu.
- After your second review, a notification asks once whether you'd star Impact Tree on
  GitHub. Either answer ends it for good; closing it asks again after five more reviews.

## 1.0.2 — 2026-11-03

No user-facing changes.

## 1.0.1 — 2026-11-03

- **Fixed:** a `.code-workspace` or dev container that opened a subfolder of the repository
  showed every changed function as deleted. Impact Tree now analyses the repository's top
  folder, and the CLI's `--repo` does the same.

## 1.0.0 — 2026-10-31

First release on the VS Code Marketplace and Open VSX.

- **Your agent's review is a main feature**: `impactTree.cards.enabled` and
  `impactTree.agents.enabled` are gone. Cards, the By card order, the review tab, **Connect
  my agent…** and **Analyse with my agent** are always there, and the local bridge your agent
  talks to starts with the window. Each analysis now also runs the entry-point search for the
  cards (a few seconds on the largest pull requests).
- **Choose my agent…** switches the agent that reviews with you (the reviewed row's `…` menu
  or the command palette): the current one is marked, the pick is saved in `impactTree.agent`
  and used by **Analyse with my agent** and **Send feedback**; **Ask each time** asks again.
- **Analyse with my agent** checks first that the chosen agent has Impact Tree's MCP server
  (Claude Code, Codex, Cursor). One that does not is offered **Connect and send**, which shows
  the command and connects it before the prompt goes out, or **Send anyway**. Before, Claude
  Code could get the prompt with no `submit_cards` tool to answer with.

- **Java** (`.java`), in the editor through Red Hat's Language Support for Java (jdtls),
  and in the PR preview and the CLI from the text. Changed methods and constructors are
  keyed by their parameter types, so each overload is its own row and an overload whose
  parameter list changed stays reviewed; signatures compare parameters, return
  types, type parameters and `throws`, a new `throws` type or `throw new` is a new throw
  path, and reduced visibility or a `static` change is the new **access changed** kind.
  Callers read as incomplete, never as "all callers updated", for overrides, overridable
  methods, method references, Lombok and other generated members, dependency-injection
  factories, while jdtls imports the project or reports a broken build path, and when VS
  Code turns a failed request into an empty answer. Without jdtls, callers come from a
  syntax index (the PR's files in the preview, the repository in the CLI). Checked on 12
  pull requests of an open-source Java JSON library against the JDK's parser and `javac`: 224 of 224 changed
  methods, every kind right; syntax-only callers 100% precision and 99.2% recall.
  In the editor, on the same pull requests: 224 of 224 changed methods, and every caller
  `javac` finds that is not listed sits on an answer marked incomplete. Java files are no longer listed as "not analysed yet".

- **One Review view**: the review opens under the row it came from (the pull request, or the
  mode under Local changes), and the separate Changes view is gone. The reviewed row holds
  the review's controls and, in its hover, the review's notices; clicking it still offers
  preview, check out or open on GitHub. Pull request rows no longer have a hover.
- **Review tab**: **Open review** shows the
  cards, grouped under Needs your attention, Behaviour changes and No behaviour change, the
  chosen card's changes with their diff hunks cut to the function, and the chosen change's
  context (your agent's before / after / when and who it affects; Impact Tree's verdict,
  callers and entry points) in a column that follows the scroll. ⚠ marks only the changes
  to look at first; `j` / `k` and `n` / `p` move between changes and cards. Read-only for now.
- **Analyse with my agent**: **Connect my
  agent…** registers Impact Tree's MCP server with Claude Code, Codex, Cursor or VS Code /
  Copilot; the agent gets the review's facts with the prompt and answers in one
  `submit_cards` call with cards in reading order and a behaviour review of each change
  (changed, may change, new or same; before / after / when; what it affects; at most five
  that need attention). Its one-line note shows on the change rows and in the diff's
  CodeLens, after the engine's text. The MCP server restarts itself on new extension code
  instead of answering from an old build.
- A TypeScript project that does not hold a file is no longer reported as a failed caller
  query.

- **Go in the PR preview and the CLI**, without gopls: the changed, added and deleted
  functions and methods and their signature kinds, read from the text with the same keys
  as in the editor (so review ticks carry over), and callers from a syntax index: the PR's
  own Go files and changed tests in the preview, the changed files' Go module(s) in the
  CLI. Calls are matched through imports, the package, a method's receiver and receivers
  whose type is written (parameters, `var`, composite literals, fields, constructor
  results); every answer stays incomplete with its reason, never "no callers". Checked on
  the 10 Go pull requests: 816 of 816 changed functions, every kind right; callers
  98.9% precision and 97.5% recall in the CLI, 99.4% and 92.0% in the preview, against Go's
  static call graph. Go files are no longer listed as not analysed there.
- **The preview's notice says what each language's syntax-only search leaves unresolved**
  (Go: calls through an interface or a function value); a changed required parameter reads
  "old calls fail loudly" instead of naming tsc, which was wrong for Go and Python.
- The no-checkout preview now runs every language through its provider; adding a language
  to it no longer touches the preview itself.

- **Python callers in the PR preview and the CLI**, without a language server, from a syntax
  index: the PR's own Python files and changed tests in the preview, the whole repository in
  the CLI. Calls are matched through imports, modules, `self`/`cls`/`super()`, constructions
  and annotated or assigned receivers; every answer stays incomplete with its scope ("syntax
  only"), never "no callers". Checked against Jedi on 22 pull requests of a Python HTTP library (99.9–100%
  precision, 98% recall across the repository) and one large pull request of a Python validation library.
- **Python in the PR preview and the CLI**, without a language server: the changed, added
  and deleted functions and methods and their signature kinds, read from the text (the
  same keys as in the editor, so review ticks carry over). Checked against Python's `ast` on the same 10 Python pull requests: 141 of
  141 changed functions, no extra, every kind right. The editor still uses Pyright. Go is
  still listed as not analysed there. `--json` output to a pipe is no longer cut at 8 KiB.
- **The base branch defaults to the remote's own default** (`origin/HEAD`), so a repository
  whose default branch is `master` reviews without a setting; it had stopped with "cannot
  resolve origin/main". A base branch set in `impactTree.baseBranch` is used as given, and a
  missing one now names the remote's default branch.
- **Python support** in the editor, through its Python language server (Pyright, from
  Pylance or Cursor's Python extension): changed functions and methods, including the
  definitions Pyright leaves out of its outline (a property getter with a setter, `@overload`
  stubs); signature changes (parameters, defaults, `*args`/`**kwargs`, positional-only and
  keyword-only, annotations, return, `@property`/`@staticmethod`/`@classmethod`) and new
  `raise` paths; callers with "updated at the call" or not; test callers from `test_*.py`,
  `*_test.py`, `conftest.py` and `tests/`; review ticks that survive edits to other functions.
  Calls on untyped objects that the server could not resolve, values, decorator
  registrations, protocol methods and constructors read as incomplete with the reason,
  never as "no callers". Checked on 10 merged pull requests of an open-source Python HTTP library (141 changed
  functions).
- **Go support** in the editor, through the Go extension's language server (gopls): changed
  functions and methods, signature changes (receiver, type parameters, parameters,
  results), callers with "updated at the call" or not, test callers from `_test.go`, and
  review ticks that survive edits to other functions. Callers that only use a function as
  a value are not counted as calls; methods implementing an interface declared outside the
  repository, and files outside the active build tags, read as incomplete with the reason.
  Checked on 10 merged pull requests of a large open-source Go command-line tool (816 changed
  functions). The PR preview and the CLI list Go files as not analysed.
- **A file that was not analysed says so on its row**: amber, counted toward "needs
  attention", with the reason in its tooltip and Details, in the editor, the preview and the
  CLI. A changed file of a language not analysed yet (Python, Java, …) names its language
  instead of reading like a docs or config file.
- **Partial clones** (`git clone --filter=blob:none`): their GitHub remote is found again;
  the Review view had said no remote points at github.com.
- **A quieter Changes title bar**: only Refresh, the tree/list toggle and Submit review (or
  Send feedback, while you have drafts) stay as icons. The filters, Previous/Next unreviewed
  and the legend moved to the `…` menu; `⌥N` / `⇧⌥N` still move between unreviewed changes.
- **A smaller Details view**: the progress bar with the reviewed and needs-attention counts,
  the selected row's name and path, and, for a red or amber row, the sentence saying why.
  A preview keeps its limits note and **Check out and analyse**. The callers table,
  signatures, tests line, threads, feedback and action buttons are gone from Details; each
  is still in the tree, its context menu or the diff.
- **Comment on this call** in a caller row's right-click menu starts a comment about that
  call: a GitHub review comment for a pull request under review, or a feedback draft for a
  local review. It goes on the call's line when the diff shows it, else on the change with
  the caller named. This replaces the 💬 that was in Details' callers table.
- **View as tree** in the Changes view folds the changed files into their folders, with the
  worst-first order kept at every level; **View as list** returns to the flat list. The
  choice is the `impactTree.fileListLayout` setting.
- The **Pull Request tab** renders the description and the timeline's comments as
  markdown (headings, lists, code, tables, task lists, links; `#123` links to that issue or
  pull request), shows who opened the pull request and when, and has a Refresh button in
  its header. The description sits beside the reviewers and labels column.
- The **Pull Request tab** also renders the raw HTML GitHub allows in a description or
  comment: a `<details>` fold, `<kbd>`, `<sub>`, a centred paragraph of badges, a template's
  `<!-- comment -->` (hidden). The output passes an allowlist sanitizer, so no tag or
  attribute outside the list, no inline style or handler, and no link other than
  http(s) or mailto reaches the tab. An image GitHub hosts (a screenshot, an attachment,
  an avatar) is shown; one from anywhere else is drawn as a link to it.
- The **Pull Request tab** loads its side column again when the GitHub sign-in lacks the
  `read:org` scope: team reviewers' names are asked for only when the scope is there
  (otherwise a requested team is listed as "A team" with a note), as the GitHub extension
  does. The tab also shows avatars, assignees and the milestone, coloured label chips,
  the timeline as comment cards with approvals and change requests marked, an "Open on
  GitHub" link, and one note instead of four when the side column cannot load.

## 0.1.0

Initial release.

- Build an impact tree from changed TypeScript and JavaScript symbols and their callers.
- Review committed branch changes, uncommitted changes, or changes since a checkpoint.
- Browse GitHub pull requests and preview changed files without checking out the branch.
- Analyse a checked-out pull request using the editor's call hierarchy.
- Track review progress with checkboxes and filters for attention, unreviewed changes,
  and unresolved conversations.
- Inspect changes and callers through the Details view, diffs, and editor navigation.
- Create GitHub review comments, manage conversations, and submit pull request reviews.
- Compute test reachability within a configurable caller depth.
- Include the Impact Tree extension icon.
