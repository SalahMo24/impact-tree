# Sending feedback to an agent: what it promises (golden area `feedback-send`)

The promises the scenarios in `scenarios.js` prove. The rows start the extension in an editor
window (`golden/harness/window.js`) on uncommitted changes, write drafts beside the code and press
"Send feedback". They read the round files, the drafts shown, what the window says, what was handed
to the agent, and the same after the window is closed and opened again. git is real; the save is
paused by a git filter of the repository's own. Written from the product code.

The round file is what makes a round saved. Before it exists, a failure changes nothing. Once it
exists, nothing that fails afterwards may hide it or have it sent again.

- **R-SEND-1** The drafts there when an agent is chosen become one round file. They leave
  "Feedback to send", in this window and after a restart, and the agent is handed the file once.
- **R-SEND-2** A draft added or reworded while the round is being saved is not in it and stays,
  also after a restart. One deleted meanwhile does not come back. It goes with the next round.
- **R-SEND-3** One send runs at a time; a second press says so and saves nothing.
- **R-SEND-4** Closing the agent picker sends nothing and keeps the drafts.
- **R-SEND-5** When the round cannot be written, that is said, the drafts stay, also after a restart,
  and no agent is started.
- **R-SEND-6** When the round is written but the editor cannot store what follows from it, the
  round is still handed over once, a warning names the file and says what may be wrong after a
  restart, and the drafts no longer wait to be sent. The next change that can be stored puts it right.
- **R-SEND-7** Without a storage folder the round is saved, and it is said that no checkpoint was.
- **R-SEND-8** A review opened while the round is being saved stays on screen.
- **R-SEND-9** Feedback on several lines keeps all of them: in the diff, in "Feedback to send", after
  a restart, in the round file, and when the next review says whether the code changed.

Not covered: a write cut off halfway through the round file, and drafts that come back after a
restart when nothing could be stored since (R-SEND-6 warns; they are not recognised as sent).
