# Reviewing a pull request in the editor: what it promises (golden area `pr-review`)

The promises the golden scenarios in `scenarios.js` and `sequences.js` prove. The rows start the extension in an editor
window (`golden/harness/window.js`), press what a person can press, by the words on it, and read
what the window shows and what GitHub holds afterwards. GitHub is a scripted server under its own
rules (`golden/harness/github.js`); the repository, `git` and TypeScript are real. Written from the
product code, not from earlier tests. A requirement is added here with its first scenario row.

What GitHub was asked, how often it was read, log lines, HTML structure, element names and the
order of independent messages are not promised. Words are, where a person decides by them.

## The Pull Request tab

- **R-TAB-1** Opening a pull request (preview or checkout) opens one tab for it without taking the
  focus, unless `impactTree.openPullRequestTab` is off. "Open pull request tab" opens it or brings
  it forward. The tab closes when another review replaces the pull request.
- **R-TAB-2** Loading, failed and loaded look different: a failed load gives the reason and Retry,
  the threads are "not loaded" in the Review view, and nothing is shown as absent.
- **R-TAB-3** Refresh shows what changed on GitHub. While it runs, and when it fails, the last
  loaded review stays, with a note. After a failed load no change is sent until a load succeeds. A
  head pushed since the analysis is never shown as the review of this one.
- **R-SHOW-1** Title, number, state, author (`ghost` when deleted), branches, description; empty
  parts say they are empty.
- **R-SHOW-2** The timeline, oldest first: who commented, approved, requested changes, reviewed.
- **R-SHOW-3** Text from GitHub cannot run script, load images from other hosts, or add links that
  are not web links.
- **R-SHOW-4** Reviewers: changes requested, awaited, approved, commented, dismissed, then by name.
  A new request outranks an old verdict; the author is not a reviewer. A team is named only when
  the sign-in may read teams; without that, only the name is missing.
- **R-SHOW-5** Up to 500 threads are read. When threads or comments are left out, the tab says so.
- **R-SHOW-6** When checks, merge state or people cannot be read, that is said, never "none".
- **R-CHK-1** Failing and pending checks are listed; passed and skipped are counted and folded.
- **R-CHK-2** A check passed only when GitHub says it succeeded; every other end is failed, pending
  or skipped.
- **R-CHK-3** Up to 300 checks are read; when there are more, it never says all passed.
- **R-CHK-4** Details opens the check's page in the browser; only https links are offered.

## GitHub's trouble

- **R-NET-1** A rejected token, a rate limit, an HTTP error, an unreadable answer and a lost
  connection each fail the load in words, with Retry.
- **R-NET-2** A plain read cut off once is asked again without troubling the reviewer.
- **R-NET-3** After a rejected token, signing in again and Retry bring the review back.

## Merging

- **R-MRG-1** Merge… can be pressed only when GitHub says the pull request can merge, the reviewer
  may write, no merge queue is used and the head is the reviewed one; otherwise the reason is shown.
- **R-MRG-2** Only the merge methods the repository allows are offered.
- **R-MRG-3** Merging asks first, naming the method and the branch, and is sent once.
- **R-MRG-4** A refusal gives GitHub's words and leaves the pull request open; a head other than the
  reviewed one is never merged; what changed while confirming is checked again.
- **R-MRG-5** When the answer is lost the outcome is "unknown", and the merge is not sent again.

## Finishing the review

- **R-SUB-1** Request Changes needs a summary; Comment needs a summary or a pending comment; one's
  own pull request can only be commented on.
- **R-SUB-2** While a change that needs attention is not reviewed or a thread is unresolved, Approve
  waits for "Approve anyway", and the tab lists what is open.
- **R-SUB-3** The review is sent once, with its pending comments, at the reviewed head; nothing else
  can be sent meanwhile; the summary is then cleared.
- **R-SUB-4** A review that failed keeps the summary, says why, and is not sent again by itself.
- **R-SUB-5** The summary being written survives a refresh and closing the tab.
- **R-SUB-6** The pending review's comments are listed (first line, at most 120 characters), counted
  in the status bar, and lead to their line.
- **R-SUB-7** Cancel review asks first, then deletes the pending comments from GitHub.

## Comments on the diff

- **R-CMT-1** Comments can start exactly on the lines GitHub's diff shows, on both sides, for the
  reviewed head only: not in a local review, not before the review is loaded, not in a file with
  unsaved edits, not in a checkout with uncommitted changes or moved to another commit.
- **R-CMT-2** Start review keeps the comment pending; Comment now posts it; with a review pending,
  Add review comment joins it. One line or several; the head or the base side.
- **R-CMT-3** An empty comment, lines of two hunks, and lines of an edited file are not sent.
- **R-CMT-4** When a comment fails, its text stays in the box with the reason, and GitHub is left
  without a half-made review. A posted comment is not offered again when only the reload failed.
- **R-THR-1** Each thread is drawn on its lines and side as Pending, Unresolved or Resolved (folded).
  Outdated, file and other files' threads are counted in the Review view, not drawn.
- **R-THR-2** Reply posts, or joins the pending review; not offered where GitHub does not allow it.
- **R-THR-3** Resolve and Unresolve.
- **R-THR-4** Only one's own pending comments can be deleted, one at a time.
- **R-THR-5** One's own comments can be edited where GitHub allows: Save, Cancel; a failed edit stays
  open with its text; a refresh does not take an open edit away.
- **R-THR-6** What is gone from GitHub leaves the diff and the counts.
- **R-SUG-1** Suggest change opens the lines' current text as a suggestion to edit, on the head side
  within one hunk; nothing is sent before a button is pressed.
- **R-SUG-2** Apply suggestion replaces exactly those lines in the checkout's file, unsaved, keeping
  its line breaks and edits elsewhere.
- **R-SUG-3** It is refused, with the reason, in a preview, for several suggestions, and when the
  lines differ from those it was written on.
- **R-CAL-1** "Comment on this call" comments on the call's line when the diff shows it; otherwise on
  the change, naming the caller with a link at the reviewed head, which can be removed.

## Viewed on GitHub

- **R-VWD-1** Ticking the last change of a file marks it viewed; unticking one takes the mark back.
- **R-VWD-2** Files viewed on GitHub are ticked here. GitHub never removes a tick; a file changed
  since it was viewed says so. Loading writes nothing.
- **R-VWD-3** A mark that failed keeps the ticks, says so on the row, and offers Retry.
- **R-VWD-4** One mark is sent at a time and the last wish per file wins; ticks made before the review
  loaded stay local.
- **R-VWD-5** At most 200 files wait to be sent; the others say they were not synced.

## Moving to another pull request

- **R-MOV-1** Each pull request keeps its own threads, ticks, marks, pending review and summary. Moving
  shows only the new one's, even where both change the same lines; moving back shows the first one's
  again, at its current head.
- **R-MOV-2** What was being read for the one left is dropped: neither its answer nor its failure shows.
- **R-MOV-3** What was being sent still lands, once, on the pull request it was written for, and its
  outcome is said; a refused review keeps its summary there. What was waiting is not sent. The new
  one loads once that is answered.
- **R-MOV-4** An open comment box, edit or suggestion draft closes with its pull request, in previews and
  in checkouts, where both show the same files.
- **R-MOV-5** A pick given up changes nothing. One that failed says why and can be refreshed; a tab the
  reviewer closed stays closed.
- **R-MOV-6** A comment, reply, edit or suggestion that was refused after its pull request was left, and
  its box closed, says which pull request it was for and offers to copy the text.

## Read in the code and not covered here

- The kept summaries' limit (20 pull requests): `test/pr-overview-panel`; the scripted GitHub holds two.
- Messages forged to the page's channel, its security policy, names from GitHub as text, and avatars'
  hosts: `test/pr-overview-panel`, `test/pr-overview-html`. The limit on files read:
  `test/pr-review-data`. The threads filter: `test/review-threads`.
- A file comment started from the tree: only the agent's cards could start one, and they are off by
  default.
- Changes during the few milliseconds a suggestion is being applied, and the 12 s and 30 s
  limits of a silent GitHub: they need a clock a black-box run does not have.
- The page's whole Markdown rendering keeps its own test (`test/markdown-html.test.js`).
