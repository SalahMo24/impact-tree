# Impact Tree

![Impact Tree icon](images/icon.png)

**You changed a function. Which callers did you forget?**

A diff shows what changed. It doesn't show what the change *does to the code that calls it*,
and the compiler is no help when a function starts throwing or a new parameter is optional.
Impact Tree turns the diff inside out: every change is listed with its callers under it,
and a caller that was left behind is red.

![A branch reviewed in Impact Tree: the change that can break callers is red, with the callers it left behind](images/readme/first-review.gif)

```
 [TS]  lockRow          2 of 3 callers not updated (1 edited nearby), 1 of 2 tests not updated  <- red: review this first
 [TS]    ├ saveSnapshot   call updated
 [TS]    ├ appendEntry    not changed
 [TS]    └ renameRow      changed, but not at the call    <- amber: edited, but not here
 [🧪]    └ lockRow.test   test
```

In the example, `lockRow` gets a timeout and now throws. One of its two tests changed.
Of the three production callers, only `saveSnapshot` was updated to catch it. `appendEntry` stayed unchanged.
`renameRow` changed in the same pull request, but the call stayed the same. GitHub
lists these files alphabetically.

Impact Tree is a workbench for a human reviewing code, not a bot that posts findings. It
runs in VS Code and Cursor, on TypeScript, JavaScript, Go, Python, Java and C#.

## What you can review

![Your own branch reviewed in Impact Tree: lockRow expanded with its callers, the diff beside it, and why it needs attention](images/readme/local-branch.png)

- **A pull request.** Sign in to GitHub and the open pull requests are listed. Preview one
  without checking it out, or check it out for the full analysis with your editor's language
  server. Comment, reply, resolve and submit the review from the pull request tab.
- **Your own branch**, before you open the pull request: the commits against the base, with
  or without your uncommitted edits.
- **What your coding agent just changed.** The **Uncommitted (agent)** mode reviews the
  working tree the way you'd review a teammate's pull request, and **Since checkpoint**
  reviews everything since a point you marked. Write what you want changed on the lines
  themselves, send it to your agent as a **feedback round**, and the next review shows what
  it did about each item.

Mark changes reviewed as you go; the review counts only what needs attention, so `2 need
attention · 3 of 5 looked at` is the definition of done.

## Install

- **VS Code**: [Impact Tree on the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=SalahMo24.impact-tree),
  or search for "Impact Tree" in the Extensions view.
- **Cursor, Windsurf, VSCodium**: [Impact Tree on Open VSX](https://open-vsx.org/extension/SalahMo24/impact-tree).
- **Command line**: `code --install-extension SalahMo24.impact-tree` (`cursor` in place of
  `code` for Cursor).

Open a repository and pick **Impact Tree** in the activity bar. The Review view lists what
you can review: your branch, in four modes, and the repository's open pull requests. Nothing
runs until you pick one; Details beside it says what each is for.

TypeScript and JavaScript are analysed everywhere. Go, Python and Java use your editor's
language server (gopls, Pyright, Red Hat's Java); see [Languages](#languages) for what each
one establishes and where its evidence ends.

---

# Reference

## What it shows

```
 [TS]  lockRow          2 of 3 callers not updated (1 edited nearby), 1 of 2 tests not updated  M    <- red icon
 [TS]    ├ saveSnapshot   call updated                      M
 [TS]    ├ appendEntry    not changed
 [TS]    └ renameRow      changed, but not at the call           <- amber icon
 [🧪]    └ lockRow.test   test
 [MD]  design-notes.md                                        M
```

- **Icon** — file type, from your icon theme; on a change row its colour is the state:
  **red** = Callers not updated (a signature or throw change; review these first) ·
  **amber** = Check by hand (callers unknown, a caller search that failed, a deleted symbol, or a
  caller changed but not on the call line) · **no colour** = Fine (callers updated, a body-only change, or
  nothing calls it) · beaker = a test that reaches this code · reopened-issue = a cycle,
  already shown higher up
- **Badge** — git status against the **review base** (not `HEAD`, so it stays correct on a PR)
- **Words** — the exact state next to the name: `2 of 3 callers not updated`, `callers unknown`,
  `caller search failed`, `all callers updated`, `1 of 2 tests not updated`, `called from 3 places`, `no callers`, `deleted`; on a caller,
  `call updated`, `changed, but not at the call` or `not changed`
- **Hover** — signatures before/after, added `throw`s, and the callers not updated, by name

Findings are ranked by **damage × invisibility to the compiler**: a new `throw` path or a
silently-omitted optional parameter outranks a signature break that `tsc` already rejects.

## Why it is not just "call hierarchy"

- **Roots are seeded from the diff.** A changed symbol that calls another changed symbol
  nests under it instead of appearing twice.
- **"Callers not updated" means the call site was not updated**, not merely that the symbol changed — a
  caller edited on the lines either side of a call is flagged, not cleared.
- **Framework edges are recovered.** A NestJS-style `bus.execute(new FooCommand())` has no
  static edge to `@CommandHandler(FooCommand)`; those are reconnected, and the
  interface-derived false callers they otherwise attract are suppressed.

## Languages

| Language | Editor (local review, checked-out PR) | No-checkout PR preview | CLI |
| --- | --- | --- | --- |
| TypeScript, JavaScript | Analysed: the bundled TypeScript compiler finds changes, the editor's language server finds callers | Analysed from the PR's own files only (syntax) | Analysed with its own TypeScript language service |
| Go | Analysed through the [Go extension](https://marketplace.visualstudio.com/items?itemName=golang.go)'s language server, gopls | Changed functions and signature kinds from the PR's text; callers from **syntax only**, in the PR's own Go files and changed tests (check out the PR to find them all) | Changed functions and signature kinds from the text; callers from **syntax only**, across the Go module(s) the changed files are in |
| Python | Analysed through the editor's Python language server, Pyright ([Pylance](https://marketplace.visualstudio.com/items?itemName=ms-python.vscode-pylance) in VS Code, Cursor's Python extension in Cursor) | Changed functions and signature kinds from the PR's text; callers from **syntax only**, in the PR's own files and changed tests (check out the PR to find them all) | Changed functions and signature kinds from the text; callers from **syntax only**, across the repository's Python files |
| Java | Analysed through Red Hat's [Language Support for Java](https://marketplace.visualstudio.com/items?itemName=redhat.java) (Eclipse JDT LS, "jdtls") | Changed methods and signature kinds from the PR's text; callers from **syntax only**, in the PR's own Java files and changed tests (check out the PR to find them all) | Changed methods and signature kinds from the text; callers from **syntax only**, across the repository's Java files |
| C# | Analysed through Microsoft's [C# extension](https://marketplace.visualstudio.com/items?itemName=ms-dotnettools.csharp) (the Roslyn language server); without it, callers from **syntax only** across the repository | Changed members and signature kinds from the PR's text; callers from **syntax only**, in the PR's own C# files and changed tests (check out the PR to find them all) | Changed members and signature kinds from the text; callers from **syntax only**, across the repository's C# files |
| Kotlin, Ruby, Rust, PHP, Swift, C, C++, Scala | Listed as "*Language* · not analysed yet" | Same | Same |

A file that was not analysed never reads as having no impact. A Go, Python, Java or C# file Impact
Tree could not analyse (its language server gave no answer, for example) is amber, counts toward **needs attention**
until you mark it reviewed, and its tooltip and Details say why.

### Go

- **Needs the Go extension.** Changed functions come from gopls's outline of each file,
  callers from its call hierarchy. Without the extension, Go files are listed as not
  analysed with a note to install it.
- **The first review waits for gopls** to load the module ("Waiting for the Go language
  server (gopls)… N s"); Impact Tree starts it in the background when Go files change.
- **Old versions of a file** are read through a temporary copy in the extension's storage
  (gopls reads only files on disk), removed as soon as gopls has answered.
- **Signatures** compare receiver, type parameters, parameters and results. Renaming a
  receiver or a named result is not a change; `T` to `*T` is. `interface{}` and `any` are
  the same type.
- **Callers that only use a function as a value** (`Args: noArgsConstraint`, a function
  passed as an argument) are not counted as calls; the change reads "passed around as a
  value, so the call sites cannot be followed". In TypeScript a function that is both called and
  passed on reads "callers unknown" once every caller found was updated.
- **A method that implements an interface declared outside the repository** (such as
  `http.RoundTripper`) may have callers gopls cannot list; it reads as incomplete rather
  than "all callers updated".
- **A file excluded by the current build tags** reads "not in the active build (build
  tags); callers were not searched".
- **Calls through interfaces are matched by type**, as gopls does: a caller can be listed
  that never reaches this particular implementation, and calls on another implementation
  of the same interface method can be listed too. These err towards showing more callers.
- **No `panic` tracking**: a new `error` result shows as a result change; a new `panic(` in
  a body is not tracked.
- **Measured** on 10 merged pull requests of a large open-source Go command-line tool (816 changed functions): every changed
  function found with no extras, every signature change classified, no caller that Go's
  static call graph finds missed, and no change shown as fine while a caller was not
  updated.
- **Without gopls** (the no-checkout PR preview, the CLI): changed, added and deleted
  functions and their signature kinds are read from the text, keyed as gopls keys them (on
  the same 10 pull requests, the same 816 changed functions as `go/parser`, every kind
  right). Callers come from a **syntax index**: the PR's own Go files and changed tests in
  the preview, every Go file of the module(s) the changed files are in in the CLI
  (`vendor/`, `testdata/` and nested modules left out; at most 3000 files / 64 MiB, then
  the changed packages and the files that mention a changed name). A call is matched
  through imports (aliases and dot-imports too), in the same package, on a method's own
  receiver, and on a receiver whose type is written: a typed parameter, `var x T`,
  `x := T{…}` or `&T{…}`, a struct or embedded field, or a constructor's result
  (`x := pkg.NewT()`). Every answer stays incomplete and says why ("syntax only"), never
  "no callers"; a method that an interface in the indexed files declares, a function used
  as a value, another build-tag variant of a function, and calls on receivers whose type
  is not written add their reason. Not resolved: calls through an interface or a function
  value, receivers from a method's result, a `range` variable or an index expression; an
  interface declared outside the indexed files (`fmt.Stringer`, `error`) is covered only by
  the general note. In the preview, a package's files outside the PR are not read, and an
  import of a nested module whose path does not end in its directory (no `go.mod` is
  fetched) is not mapped. Checked against Go's static call graph within the indexed files:
  98.9% precision and 97.5% recall in the CLI, 99.4% and 92.0% in the preview, every
  caller listed that the call graph does not have a call into a file behind build tags
  (which it does not build), and every miss on an answer marked incomplete.

### Python

- **Needs the editor's Python language server** (Pylance in VS Code, Cursor's Python
  extension in Cursor; both are Pyright). Without it, Python files are listed as not
  analysed with a note to install it. The first review waits for it ("Waiting for the
  Python language server (Pyright)… N s").
- **Changed functions** are module functions and methods (`Class.method`, nested classes
  too). A `def` inside a function is part of its parent's body. Definitions Pyright leaves
  out of its outline (a property getter that has a setter, `@overload` stubs, one of two
  definitions in an `if`/`else`) are read from the text, so a change in them is not lost.
- **Signatures** compare parameters (`self`/`cls` left out, so renaming them is no change),
  defaults, `*args`/`**kwargs`, positional-only and keyword-only markers, annotations and
  the return annotation. Changing `@property`, `@staticmethod` or `@classmethod` is a
  signature change; other decorators are not. A new `raise SomeError` in a function's own
  body is a new throw path. Reformatting an annotation is no change; changing its quote
  style is.
- **Callers on untyped objects.** Pyright finds `obj.method()` only when it knows `obj`'s
  type. Impact Tree searches the repository for calls by the method's name that Pyright
  could not resolve; if there are any, the answer reads as incomplete ("N calls by this
  name that the language server could not resolve"), never as complete. Common names
  (`get`, `items`) can make this amber more often than needed, and the search checks at
  most 50 calls per method ("more than 50 calls by this name; N not checked").
- **Read as incomplete, never "no callers":** a function used as a value (a callback, a
  dict entry, `functools.partial`); a function registered by a decorator (`@app.route`,
  `@pytest.fixture`) with no caller found; a method Python calls itself (`__hash__`, `__eq__`, `__enter__`, …);
  and a class's `__init__`, whose constructions (`Client(...)`) Pyright does not list as
  its callers.
- **Not detectable:** `getattr(obj, "name")()`, `operator.methodcaller`, calls built from
  strings, and calls through a base class's method that reach an override at run time.
- **Measured** on 10 merged pull requests of an open-source Python HTTP library (141 changed functions): every
  changed function found with no extras, every signature change classified, and every
  caller the Jedi analyser finds that Impact Tree does not list sits on an answer marked
  incomplete.
- **Without the language server** (the no-checkout PR preview, the CLI): changed, added and
  deleted functions and their signature kinds are read from the text, the same way (on the
  same 10 pull requests, the same 141 changed functions as Python's `ast`, every kind right).
  Callers come from a **syntax index**: the PR's own Python files and changed tests in the
  preview, every Python file of the repository in the CLI (at most 3000 files / 64 MiB).
  A call is matched by name through imports and modules, `self.`/`cls.`/`super()` in a
  class and its indexed bases, `Cls(...)` constructions, and receivers annotated or assigned
  as a class; a property read on such a receiver counts. Every answer stays incomplete and
  says why ("syntax only", calls on receivers it could not resolve), never "no callers".
  Not resolved: `Cls.m(`, `Cls().m(`, `self.x.m(`, `with … as x` receivers, f-string fields.
  Checked against Jedi: on 22 pull requests of the same library, 99.9–100% precision and 98% recall
  across the repository (69–90% in the preview, which sees only the PR's files); on
  a large pull request of a big Python validation library, recall 96.8%, and every caller listed that Jedi's reference search
  missed is a real call (Jedi's own `goto` confirms all 456 sites).

### Java

- **Needs Language Support for Java by Red Hat** (`redhat.java`, which bundles its own Java
  runtime). Without it, Java files are listed as not analysed with a note to install it.
  The first review waits for it ("Waiting for the Java language server (jdtls)… N s"); a
  project's first import, with its Maven or Gradle dependencies, can take over a minute.
- **Changed methods** are the methods and constructors of every class, interface, enum and
  record, nested types included, keyed by their parameter types (`Codec.toJson(Object,
  Appendable)`; generics erased, so `getAdapter(TypeToken<T>)` is `getAdapter(TypeToken)`),
  so each overload is its own row. When one overload of a name disappears from a file and
  one appears, they read as one signature change, and a reviewed row stays reviewed. An enum
  constant's body and an anonymous class in a field are keyed by that member; anonymous and
  local classes and lambdas inside a method are part of its body. Editing only a method's
  Javadoc does not mark it changed.
- **Signatures** compare parameters (varargs and arrays as written), the return type, type
  parameters and `throws`. A new type in `throws`, or a new `throw new X(…)` in the method's
  own body (not in its lambdas or anonymous classes), is a new throw path. Reduced
  visibility, or `static` added or removed, is **access changed**: old callers stop
  compiling. Widening access is no change.
- **Read as incomplete, never "all callers updated":** a method that overrides or implements
  another (jdtls lists the supertype method's callers with its own, so the list is too
  wide), or that is overridden in the workspace; a method used through a method reference
  (`Foo::bar`); a no-argument constructor of a class that is not final (a subclass's
  implicit `super()` is not a listed call); `@Bean`/`@Provides`/`@Produces` factory methods;
  members of a class processed by Lombok, AutoValue or another annotation processor (the
  generated members are not read); an empty answer for an overridable method (VS Code turns
  a failed call-hierarchy request into an empty one); and any answer taken while the
  language server is still importing the project, after a build file changed, or while it
  reports a broken build path (it lists no calls in a project that targets Java 6 or older).
  A dependency-injected class's constructor with no caller reads as built by the container.
- **Not followed:** reflection (`Method.invoke`, `Class.forName`), objects built or called
  by a dependency-injection container, and an override in a named class written without
  `@Override` (other than `equals`, `hashCode`, `toString`).
- **Old versions of a file** are read through a temporary copy in the extension's storage,
  removed as soon as jdtls has answered.
- **Measured** on 12 merged pull requests of an open-source Java JSON library (224 changed methods): every changed
  method found with no extras, every signature change classified, no change shown as fine
  while a caller was not updated, and every caller `javac` resolves that Impact Tree does
  not list sits on an answer marked incomplete (overall recall 94.1%). Most extra callers
  are jdtls listing a supertype method's callers for an override, on answers already marked
  incomplete.
- **The first answers after the language server starts** read incomplete until it has
  settled: 30 s after it reports ready with no project import, or, when a build file
  changed since its last import, until it re-imports the project.
- **Without the language server** (the no-checkout PR preview, the CLI): changed, added and
  deleted methods and their signature kinds are read from the text with the same keys as in
  the editor (on the same 12 pull requests, 224 of 224 changed methods as the JDK's own parser
  finds them, every kind right). Callers come from a **syntax index**: the PR's own Java
  files and changed tests in the preview, every Java file of the repository in the CLI
  (`target/`, `build/`, `out/` and generated sources left out; at most 3000 files / 64 MiB,
  then the changed packages and the files that mention a changed name). A call is matched
  through imports (single-type, on-demand and static) and the package, on `this`, `super`
  and inherited methods within the index, on static `T.m(`, constructors (`new T(`,
  `this(`, `super(`, enum constants), and on receivers whose type is written: parameters,
  fields, locals (`var x = new T(…)`, casts, `instanceof T x`), and a method's declared
  return type. Overloads are matched by the number of arguments; when several match, each
  is listed and the answer says so. Every answer stays incomplete and says why ("syntax
  only"), never "no callers". Not resolved: calls through an interface or an override,
  untyped lambda parameters, `var x = f()`, type parameters and array elements. In the
  preview, files outside the PR are not read. Checked against `javac`'s own resolution
  within the indexed files on the 12 pull requests: 100% precision and 99.2% recall in
  the CLI and in the preview, every miss on an answer marked incomplete.

### C#

- **Needs Microsoft's C# extension** (`ms-dotnettools.csharp`) and a .NET SDK. Impact Tree
  starts the extension when a diff has C# files, and the first review waits for it to load
  the solution ("Waiting for the C# language server (Roslyn) to load the projects… N s"),
  then reads callers from the syntax index if the load takes too long. Roslyn
  starts its build host with the `dotnet` on your `PATH`, and it needs the projects'
  packages restored. Where the C# extension is not installed (Cursor, for example, has
  its own C# extension instead), callers come from the syntax index described below, and each
  answer says so ("no answer from a C# call hierarchy: callers from syntax").
- **When the projects did not load**, Roslyn still answers from the open file alone. Impact
  Tree checks each answer against the syntax index, and once per load asks Roslyn for one type
  of another project of the solution. If either shows Roslyn missed something, the missed
  callers are added, every C# answer of that review is marked incomplete, and the review row
  reads **C# callers incomplete**, with the reason in its tooltip. Calls under `#if`/`#else`
  and callers in projects outside the loaded solution do not count as missed.
- **Changed members** are the methods, constructors (a primary constructor's parameter list
  is the type's constructor), properties and indexers with bodies, interface and `abstract`
  members (body-less properties and indexers included), explicit interface implementations
  (`Store.IStore.Get(int)`), operators and conversions, nested types included. They are keyed
  by their parameter types as written, without namespaces, generic arguments erased and `?`
  kept (`UserManager.GetUserById(Guid)`, `Repo<1>.Find(int?)`), so each overload is its own
  row; one overload out and one in pair as a signature change, as in Java. Local functions and
  lambdas are part of their method's body; top-level statements are one member named after
  the file. Auto-properties, fields and events are not members: a `required` or `init` change
  or a DTO's shape has no row.
- **Signatures** compare parameters (with `ref`/`out`/`in`/`params`/`this`), the return type
  and type parameters. A changed default value is **default changed** (callers that omit the
  argument get the new value; C# compiles defaults into the caller). `async` follows the return
  type, never the keyword. Access that is not a superset of the old (`public` ⊃ `protected
  internal` ⊃ `protected`, `internal` ⊃ `private protected` ⊃ `private`), or `static` added
  or removed, is **access changed**. A new `throw new X(…)` in the method's own body is a new
  throw path. A `?` added to `string`, `object`, `dynamic` or an array is no change; on other
  types it is a type change, since without the compiler Impact Tree cannot tell a reference
  type from a value type. Attribute changes and `virtual` removed or `sealed` added show in
  the header diff with no kind.
- **Calls through an interface or an override** are listed on the implementing method,
  labelled "through `IFoo`" (or "through `Base`"). Such a call may run this method or
  another implementation, so the answer stays incomplete and says how many implementations
  were seen. A class that implements `IFoo<A>` and `IFoo<B>` gets each instantiation's calls
  on its own overload. When a PR changes both `IFoo.M` and `Impl.M`, the same callers show
  twice — as direct callers of `IFoo.M` and, labelled "through `IFoo`", of `Impl.M`. That is
  expected.
- **Read as incomplete, never "all callers updated":** a member used as a method group or
  delegate; members of a project that also has `.razor`, `.cshtml` or `.xaml` files ("Razor/XAML
  calls are not read"); a record's primary constructor (deconstruction, `with` and patterns are
  not followed); generated or partial members (`[GeneratedRegex]`, `[LoggerMessage]`,
  `[JsonSerializable]` and other source-generated halves). A class built by the
  dependency-injection container with no caller reads as DI-constructed.
- **Entry points:** controller actions, with their route (`GET /Users/{userId}`: class and
  action `[Route]`s, `[Http*]` templates, `[controller]`/`[action]` filled in), minimal-API
  handlers (`app.MapGet("/r", Handler)`, with a `MapGroup` prefix in the same method), gRPC
  service overrides, hosted services (`BackgroundService.ExecuteAsync`, `IHostedService`
  start and stop), `static Main`, and a project's top-level statements as its start. A
  MediatR `Handle` ends unknown: dispatch through `Send`/`Publish` is not followed yet.
- **Not followed:** reflection, `dynamic`, objects the dependency-injection container builds
  and calls, MediatR `Send`/`Publish`, and calls from Razor, Blazor or XAML. `.razor`,
  `.cshtml`, `.xaml`, F# and Visual Basic files are not analysed: they show as changed files
  with no call graph. `.csproj`,
  `Directory.*.props`, `global.json` and `appsettings*.json` changes are listed, not read.
  Generated files (an `<auto-generated>` header, Entity Framework migrations and model
  snapshots) are listed as generated.
- **Measured** in the editor on 10 merged pull requests of an open-source .NET media server
  (167 changed members), against Roslyn's own resolution at each head: every changed member
  found with no extras, every header change classified, 214 direct callers listed with none
  wrong, every call through an interface labelled as one (99 of 99), no change shown as fine
  while a caller was not updated, and every caller Roslyn resolves that Impact Tree does not
  list sits on an answer marked incomplete (recall 99.5%).
- **Without the language server** (the no-checkout PR preview, the CLI, and the editor without
  the C# extension): changed, added and deleted members and their signature kinds are read from
  the text with the same keys as in the editor (every member Roslyn's parser finds, on two
  open-source code bases). Callers come from a **syntax index**: the PR's own C# files and
  changed tests in the preview, every C# file of the repository in the CLI (at most 3000
  files / 64 MiB, then the changed projects and the files that mention a changed name) and
  in the editor (at most 8000 files / 96 MiB, built in a worker). A call is matched through
  `using` directives (global and SDK implicit ones included), namespaces, `this`/`base` and
  inherited members, static `T.M(`, constructors (`new T(`, target-typed `new(`,
  `: this(`/`: base(`), extension methods by their `this` type and namespace, and receivers
  whose type is written: parameters, fields, properties, locals (`var x = new T(…)`, casts,
  patterns), and a method's declared return type. Calls through interfaces and overrides it
  sees are listed and labelled as in the editor. Overloads are matched by the number of
  arguments; when several match, each is listed and the answer says so. Every answer stays
  incomplete and says why ("syntax only"), never "no callers". Not resolved: extension
  methods on types outside the indexed files, untyped lambda parameters, `var x = f()`,
  generic type parameters and `dynamic`. Checked against Roslyn's resolution on the same two
  code bases: no wrong direct caller, every labelled row a call that may reach the method,
  and 82.9% of Roslyn's callers found.

## Review workflow

- Open **Impact Tree** in the Activity Bar. The **Review** view lists local change
  modes and, after signing in to GitHub, open pull requests for the workspace repository.
- **Search pull requests…** (the search button on the Review view, the first row under
  **Pull requests**, or `⇧⌥P`) finds a PR by `#number`, title, or author, including PRs in
  collapsed groups, with the ones you opened recently first. A number that is not in the
  loaded list (closed, merged, or past the first 100 open PRs) can be looked up on GitHub.
- Review local changes in **Branch vs base**, **Branch + uncommitted**, **Uncommitted
  (agent)**, or **Since checkpoint** mode. **Uncommitted (agent)** is useful for reviewing
  edits made by a coding agent.
- Preview a GitHub pull request without a checkout, or check out its branch for
  analysis using the editor's language server. A no-checkout preview searches the
  files supplied by the PR and cannot establish callers outside those files; it analyses
  TypeScript, JavaScript, Python, Go and Java (Python, Go and Java callers from syntax
  only).
- Pick a mode or a pull request: its review opens **under that row** in the Review view, as
  the GitHub Pull Requests extension nests a pull request's files. While a review is open the
  view shows that row alone, with **Review something else…** above it to bring the pull
  requests and local modes back (the next review of another source hides them again); so a
  change sits two levels deep, not eight. The reviewed row carries
  the review's controls (Refresh, **Find the tests that
  cover this review** until that search has run, Submit review or Send feedback; Show only
  needs attention and the rest in its `…` menu), and its hover
  lists the review's notices, such as a fetched base, files not analysed or a Preview's
  limits (a Preview says `preview` on the row). A change whose tests were not searched says
  so in its hover, not in a row of its own. Clicking it
  again still offers preview, check out or open on GitHub. Other pull request rows have no
  hover. **Details** below shows your review progress and, for a change that needs a look,
  why. Changed files are shown in their folders, with folders and files
  ordered worst first at every level and a folder ranked by its worst file (a folder has no
  checkbox; its files keep theirs). Changed lines in no function are a **Top-level changes**
  row, last under their file; a file with nothing else is that one row. Track progress
  by marking changes reviewed, and filter (the reviewed row's `…` menu) for what needs attention (callers not updated, or
  callers to check by hand), unreviewed changes, or unresolved conversations. Progress
  counts only the changes that need attention: the view reads `2 need attention · 3 of 5
  looked at`, and the status bar and Details say the same. A review where nothing needs
  attention says `nothing needs attention` and keeps its files in one collapsed
  **Browse all** row (`Nothing to flag in what was searched` when the analysis was
  incomplete, such as a Preview); any change can still be marked reviewed.
  Previous/Next unreviewed (`⇧⌥N` / `⌥N`) and the legend are also in the view's `…` menu.
- For a GitHub PR, add review comments (in the diff, or **Comment on this call** on a
  caller row, which names the caller when its call is outside the diff), reply to or resolve conversations, and
  submit a review from the pull request tab. Picking a PR from the list, to preview or to
  check out, opens that tab with its description, checks, reviewers, labels and merge state.

### Feedback rounds with a coding agent

- While reviewing local changes or a checked-out pull request, leave **feedback** in the
  diff's comment box, or right-click a caller in the tree and pick **Comment on this call**.
  Drafts collect in **Feedback to send** at the
  top of the review. In a checked-out pull request, VS Code asks whether a new comment is a
  GitHub review comment or feedback for your agent.
- **Send feedback** (✈ on the reviewed row; hold ⌥ for **Send feedback to…**) writes the drafts
  to `.impact-tree/feedback/<date>-<n>.md`, records a checkpoint, and hands the round to
  Claude Code or Codex (in a terminal), the editor's chat (Copilot Chat, Cursor; you press
  Enter), or the clipboard. The agent is asked to write `Status: done` or
  `Status: skipped — reason` under each item.
- The next review shows **Feedback round N** first: for each item, what the agent wrote and
  whether the code near it changed. "Done" with no code change, skipped, or anything unknown
  is amber. **Reply in next round** starts a new draft at the same place.
- The feedback files are yours: Impact Tree never deletes them. Kept together they record
  how you want code written, and can later be turned into rules for your agents.
- Checkpoints are snapshots of the working tree, kept in the editor's storage for this
  workspace, not in `.git`. Old ones are removed automatically; **Clean up stored data**
  (the reviewed row's right-click menu) shows what is stored and deletes it on confirmation.

### Experimental: cards, the review tab and your coding agent

Off by default. Turn on `impactTree.cardsAndAgent` and reload the window to use them; while it
is off none of their work runs. Feedback rounds, above, do not need it. The bridge your agent
talks to is a local socket in a private temporary folder, guarded by a token; nothing leaves your machine. Only
reviews of a checked-out branch take part; a pull request preview does not.

- **Cards** group a review's changes into related cards, with the entry points each card
  reaches. The Review view lists them in the **By card** order: **Order by card** (the layers
  icon on the reviewed row; `impactTree.reviewOrder`, kept for the
  workspace) draws one row per card, a sparkle for your agent's card and layers for the engine's.
  A card row reads `4 changes · 2 need attention`; cards that hold a change that needs
  attention come first, then the larger ones, sweeps last; under a card its changes, worst
  first, each drawn once (a change in two cards sits under the first). The files no card
  touches, and the changes the cards left out, are under **Other changes**. Reviewed marks, filters,
  Next/Previous unreviewed and the counts are the same in both orders; **Order by file**
  goes back. The sidebar holds the Review and Details views only. **Open review** (on the
  reviewed row) opens the **review tab**:
  the cards listed to the left under Needs your attention, Behaviour changes and No
  behaviour change; the chosen card's changes in the middle, each with its diff hunk (cut to
  the function's lines) and ⚠ on the ones to look at first; and the chosen change's context
  to the right: what your agent said (before / after / when, who it affects) and what Impact
  Tree found (verdict, callers, entry points). `j` / `k` and `n` / `p` move between changes
  and cards. The tab is read-only.
- **Connect my agent…** registers Impact Tree's MCP server with Claude Code, Codex, Cursor
  or VS Code / Copilot. **Analyse with my agent** then hands your agent the review's facts
  (inline in the prompt, or in a file when they are large) and the agent answers in one
  `submit_cards` call: cards in reading order and, for each change, whether its behaviour
  changed, may change, is new or is the same, with before / after / when and what it
  affects, plus at most five changes that need your attention.
- **Choose my agent…** (in the command palette, and with this setting on also the agent button
  on the reviewed row and its `…` menu) switches the agent that reviews with you. The button shows the current agent's
  icon (Claude Code, Codex, Cursor, Copilot, a clipboard for no agent). The picker groups
  the choices by agent, with how the prompt reaches it under each: Claude Code in a terminal
  or its VS Code panel, Codex in a terminal, Cursor's chat, the editor's chat, copying the
  prompt, or **Ask each time**. The current one is marked; the pick is saved in `impactTree.agent` and used by **Analyse with my agent**
  and **Send feedback**.
- The agent's one-line note shows on the change rows, after the engine's own text, and a change row's icon is the agent's own: a pencil for changed, a
  question mark for may change, a plus for new, none for same behaviour. The changes the agent
  names in `attention` need attention beside the ones the engine flags (callers not updated,
  or to check by hand): one set orders the cards and feeds the badge, the status bar,
  Details, the approve check and the review tab's Needs your attention column. **Analyse with
  my agent** is a sparkle on the reviewed row (and in its `…` menu); while your agent works the
  review shows `Waiting for your agent… (asked 14:58)` with a cancel button. With a result,
  the `…` menu offers **Undo agent result** and **Show engine cards** / **Show agent cards**;
  the first line of the agent's summary is in the reviewed row's hover and all of it on the
  review tab. A result for another state of the branch is a notice in the hover and is not used.
- **The agent's notes beside the code.** In the review diff, each change the agent described
  has a read-only comment on its first line, under *Impact Tree: your agent's notes* in the
  Comments panel: what the agent said (changed, may change, new or same behaviour; before,
  after, when), the callers it says are affected (a caller Impact Tree finds is a link that
  opens the call), the engine's own sentence about the change in italics, and who wrote it.
  The note is open when the change needs attention and closed otherwise. Its buttons are
  **Mark reviewed**, **Reply in next round** (a feedback draft on that line, in a local review
  or a checked-out pull request) and, for a pull request under review, **Post to the PR…**,
  which opens a GitHub comment holding the note's text for you to edit and send. Nothing is
  sent by itself. The notes go with the result: **Undo agent result**, **Show engine cards**
  or a result for another state of the branch removes them.
- Results are kept in this workspace. The window listens on a local socket in a private
  temporary folder, guarded by a token; nothing leaves your machine. Only a checked-out
  branch takes part, not a pull request preview. The MCP server restarts itself when the
  extension's code changes.

## From source

```bash
git clone https://github.com/SalahMo24/impact-tree
cd impact-tree
npm ci
ln -s "$PWD" ~/.vscode/extensions/SalahMo24.impact-tree-dev
# or ~/.cursor/extensions/... for Cursor
```

Restart the editor, open a git repository, and run **Impact Tree: Refresh**. A source install
sends no usage data: the telemetry key is only added when the extension is packaged.

To build a `.vsix` yourself, run `npm run package`.

## CLI

```bash
npm run analyze -- --repo /path/to/repo --mode pr --base main
```

Modes (the `--mode` value, then the name the extension shows): `pr` (Branch vs base) ·
`branch` (Branch + uncommitted) · `working` (Uncommitted (agent)) · `checkpoint` (Since
checkpoint, from a recorded SHA).

## Settings

| setting | default | |
|---|---|---|
| `impactTree.mode` | `pr` | which diff to review: `pr` = Branch vs base, `branch` = Branch + uncommitted, `working` = Uncommitted (agent), `checkpoint` = Since checkpoint |
| `impactTree.baseBranch` | empty: the remote's default branch (`origin/HEAD`, such as `main` or `master`) | always resolved to `origin/<branch>` |
| `impactTree.iconMode` | `symbol` | `file` glyphs or `symbol` kinds on code rows |
| `impactTree.rowDetail` | `hover` | a change row's verdict words and kinds in the tooltip, or `inline` |
| `impactTree.prewarm` | `true` | index at startup so the first run is fast |
| `impactTree.reachDepth` | `2` | caller levels searched for the tests that cover a change, from 1 to 6 |
| `impactTree.tierA.maxFiles` | `300` | maximum files fetched for a no-checkout PR preview |
| `impactTree.openPullRequestTab` | `true` | open the pull request tab when you preview or check out a PR from the list |
| `impactTree.cardsAndAgent` | `false` | experimental: cards, the review tab and connecting your coding agent; reload the window after changing it |
| `impactTree.agent` | `ask` | the agent **Send feedback** (and **Analyse with my agent**) hands its prompt to: `claude`, `claude-vscode`, `codex`, `cursor-chat`, `chat`, `clipboard`, `save`, or `ask`; switch it with **Choose my agent…** |
| `impactTree.reviewOrder` | `files` | list the review by `files` or by `cards` (needs `impactTree.cardsAndAgent`; a review without cards is listed by file); also **Order by card** / **Order by file** on the reviewed row |

## Logs and telemetry

**Logs.** **Impact Tree: Show Log** opens the extension's log. It stays on your machine. Use
**Developer: Set Log Level…** to show more or less, and paste it into a bug report when asked.

**Telemetry.** To find out what breaks and which features are used, Impact Tree sends anonymous
usage events and error reports to PostHog. It follows the editor's telemetry setting: set
`telemetry.telemetryLevel` to `off` to send nothing, or `error` to send error reports only.

What is sent:

- the event name (`activated`, `command.used`, `analysis.finished`, `agent.handoff`, `agent.submitted`, `feedback.sent`, `starPrompt.answered`, or an error report);
- which Impact Tree commands you run: the first run of each command in a window, by its id;
- your Impact Tree settings that switch features on or off (for example the review order); for free-text settings such as the GitHub remote, only whether one is set;
- counts and timings: changed files and symbols, findings, callers not updated, warnings, how long an analysis took, changed symbols per language;
- the mode (`pr`, `checkpoint`…), the kind of review (local, checked-out PR, preview), and which agent (`claude-vscode`, `chat`…);
- when an agent sends a result: which agent app sent it (`claude-code`, `cursor`…), its model family and version (`claude-opus` 5.5, `gpt` 5.1…) as the agent reports it, how many Impact Tree tools it called, and counts of what the answer holds (notes, pseudocode diffs, cards). An agent or model not on Impact Tree's list is sent as `other`;
- for the GitHub star request: whether you chose star, no thanks, or closed it;
- for an error: its type (for example `TypeError`), where in Impact Tree it happened, a reason code from a fixed list (for example `BASE_UNRESOLVED`), and the stack frames inside Impact Tree's own files;
- the extension, editor and OS versions, and the editor's anonymous machine id.

What is never sent: your code, file or folder names, symbol names, repository, branch or pull
request names, error messages, or anything an agent writes (a model it names is sent only as its family and version). [`telemetry.json`](telemetry.json)
lists every event and property.

## Performance

Caller resolution needs the language server's project index. That build dominates
everything else, so the extension warms it at startup rather than on your click.

```
language server index   10–34s   once per window, in the background
analysis after that     ~3.5s    median query ~300ms
```

The extension reuses the editor's running server, so it never builds a second program.

The index is rebuilt after a checkout, and in a large monorepo that can take a minute.
While it loads, one caller search asks the server and the others wait, sending nothing,
instead of all timing out after 5 s. The moment the server answers, they all run. Each
language's server is waited for on its own, for at most 2 minutes from the first search of
that load; a new analysis does not restart that time (a checkout, which reloads the server, does). Any that still time out are retried once
the server answers, while the review stays open; the view says so. Refresh asks again at any time.

## Tests

See [the coding style guide](docs/CODING_STYLE.md) for implementation requirements,
their rationale, examples, and verification expectations.

To see a change working in a real VS Code, with screenshots and text an agent can read, run
`node scripts/drive.js`; see [driving the extension](docs/driving-the-extension.md).

`npm test` is self-contained: the stages that analyse a repository run against a small
TypeScript monorepo that `test/fixture-repo.js` builds in a temporary directory, with a
branch that changes signatures, bodies, a `.tsx` component and a README. To aim those
stages at a real repository instead:

```bash
IMPACT_TREE_TARGET_REPO=/path/to/repo npm test
```

`npm test` runs every file in `test/suite.js` in parallel child processes, slowest first
(about 90 s on 12 cores; `--concurrency N`, `--only <substring>`, `--verbose` and `--deadline-s N`
tune it). `npm run test:quick` runs only the files that finish in a few seconds, and
`npm run test:serial` runs one file at a time. A test file missing from `test/suite.js` fails
the run, so list new files there.

Against the built-in fixture, or with `CI` set, a stage that finds nothing to check fails
rather than skipping. Recorded fixtures embed real paths and symbol names from whatever
repo they were captured against, so they are gitignored. Regenerate locally with
`npm run record`.

## Limitations

1. **TypeScript, JavaScript, Go, Python, Java and C# only.** Go, Python, Java and C# are
   analysed in the editor, with its language server for each; previews and the CLI read them
   from their text, with callers from syntax only. Throw analysis is TypeScript, JavaScript,
   Python (`raise`), Java (`throws`, `throw new`) and C# (`throw new`). See
   [Languages](#languages).
2. **Cross-service edges do not exist statically.** HTTP, queue and workflow boundaries
   cannot be resolved, and shared type names are not call edges.
3. **Full project analysis may require the project's dependencies and language server.**
   No-checkout previews use syntax-only analysis of the PR files. The extension ships
   its own TypeScript parser, but a preview does not establish the full project call graph.
4. **Value-passed functions report `unknown`, not zero** — a function handed to
   `transaction(fn)` is referenced without being called, so call hierarchy sees nothing.
5. **Deleted symbols have no current AST**, so their surviving callers are approximate.
6. **CommonJS and config-less projects use a syntactic index for cross-file callers.**
   It follows static `import` and string-literal `require()` only; tsconfig `paths` and
   bundler aliases are not applied there.
7. **Framework edges from test files may be missing**, since a project's `tsconfig.json`
   usually excludes tests and the editor never loads them.

## Roadmap

- Add filters for untested blast radius and changes crossing project boundaries.
- Export the impact tree as a PR comment.

For the scope of the initial release, see [the changelog](CHANGELOG.md). For the
coverage of no-checkout previews, see [the preview analysis documentation](docs/tier-a.md).

## License

[MIT](LICENSE)
