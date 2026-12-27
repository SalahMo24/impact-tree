# The review tree: what it promises (golden area `review-tree`)

The promises the scenarios in `scenarios.js` prove. The rows start the extension in an editor window
(`golden/harness/window.js`), open a review and read the tree as a person does: every row in order,
its words, its colour (red, amber or none), what it says under the pointer, its status letter. git is
real, and so is the TypeScript language service behind the editor's commands. Written from the
product code. Colours and words are promised; which icon a row has, and the exact wording of a hover, are not.

A row must never look better than what is known: "nobody calls it" is said only after a search that
could have found a caller.

**Verdicts**
- **R-VER-1** When a signature changes or an error is added, callers whose call line did not change
  make the row red and are counted, the ones edited nearby too. The hover names the change, both signatures and those callers.
- **R-VER-2** When every caller moved with it, or nothing calls it, the row says so and has no colour.
- **R-VER-3** When its callers cannot be known, the row is amber and the hover says why: passed around
  as a value, built by a container, or a search that failed.
- **R-VER-4** A change inside a function says how many places call it and is not flagged for callers
  that did not change. When they are unknown it is amber and says so.
- **R-VER-5** A removed function is amber: its former callers were not searched.
- **R-VER-6** When the search found some callers but may have missed others, the row says so. Callers that
  all moved then leave a changed signature amber, and it counts as flagged.
- **R-VER-7** Every kind of change to what a function takes, returns or throws is named. A parameter that only
  got another name, and an error that only got another message, are changes inside the function.
- **R-VER-9** When every caller found moved but the function is also handed on without being called, the row is
  amber: others may call it. This includes destructuring defaults and callbacks in tests. A type, a `typeof` check, a comment, a tag or an export hands it to nobody.
- **R-VER-8** Functions inside methods, class fields and constants are followed like any other.

**Order**
- **R-ORD-1** In a file: worst first, then by line; lines outside functions come last, each place named.
- **R-ORD-2** Files and folders: worst first, then more flagged, then larger, then by path. The way to the first file starts open, the rest closed.

**Files and folders**
- **R-FIL-1** A folder with one folder in it and no file is one row with it. Its row counts what is flagged under it.
- **R-FIL-2** A file has the letter and colour of its status; a change in it has the letter only. The hover has the whole path.
- **R-FIL-3** A file that could not be analysed is amber, counts as flagged and says why. A language not covered is named, not flagged.

**Names**
- **R-NAM-1** A row names the class or project of a function only when that tells rows apart; the hover always has the whole name.

**Callers**
- **R-CAL-1** Callers are in order of path, then name. Several in one file are one row with the worst state among them. A caller already above is not opened again.
- **R-CAL-2** Tests that call a function are shown as tests and are not counted as callers left alone. When
  some of them were not updated the row says how many, never that all callers were updated.
  Incomplete searches still count unchanged tests among the callers found.
- **R-CAL-3** A caller edited elsewhere than at the call, or at only some of its calls, is amber and says so.
- **R-CAL-4** A review of commits does not show callers in files git does not know.

**Tests, previews, settings**
- **R-TST-1** Before the tests are searched nothing reads as untested; the hover says they were not searched and how to.
- **R-TST-2** After it, a change says which test reaches it, how far none was found, or that it is not known.
- **R-PRE-1** In a preview, callers and tests that were not found are unknown, never none, and callers that were found are never all of them.
  If a file could not be read, an empty search describes only the files searched.
- **R-PRE-3** A file renamed and edited is compared with its old text, in a preview and in a local review.
- **R-PRE-2** The row of the review says what a preview cannot see, for each language read from its text.
- **R-OPN-1** A click opens what the row is about: the diff at a change, the call of a caller, a deleted file as it was. Callers can be commented on; a change can list its callers.
- **R-SET-1** `rowDetail: inline` adds what changed to the row. With file icons a flagged row keeps its colour.

Not proven here:
- Without a tsconfig.json, one call in a constructor is counted as two callers (a defect).
- A call at the top of a file is named by folder and file joined with a dot (`src/c.top.ts`, a defect).
- The hover of a new function says "Only the body changed" (a defect).
- A caller with several calls opens at its first one, also when that one was updated and another was not.
- Callers through an interface or a base method (other languages).
- Ticks, filters and progress; loading, errors and empty reviews; cards and the agent's notes.
