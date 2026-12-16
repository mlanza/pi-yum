# Baton delivery modes

Baton creates a fresh session carrying the last textual assistant response, an optional `--baton-file` prefix, and an optional addendum.

## Slash command (default: stage)

```text
/baton
/baton Keep the public API unchanged.
/baton --mode stage Optional addendum
/baton -m edit Optional addendum
/baton -m submit Continue the remaining work.
```

Both `--mode <mode>` and `-m <mode>` are supported at the beginning of the arguments. Modes:

- **stage**: append visible context to the new session with `triggerTurn: false`; do not act and leave the editor empty. Add further `/tell` statements or submit a normal prompt when ready.
- **edit**: place the complete handoff in the editor, without acting.
- **submit**: immediately send the handoff as a user prompt and start the agent.

Invalid or missing mode values are rejected before waiting for idle or replacing the session. Legacy `--submit` and `--no-submit` flags are removed; equals syntax is not supported.

## Prepare a handoff with `/baton pass`

```text
/baton pass                         # prepare, then stage (default)
/baton pass -m edit                  # prepare, then leave an editor draft
/baton pass --mode submit Continue the outstanding work.
```

Pass prints a visible baton banner in the current session and triggers the agent to answer this request:

> Please summarize what's happened, what's been learned, and what still remains so that a fresh agent has enough of the important context to continue the work.

After a successful, nonempty textual response and final settlement, it automatically invokes baton with the selected delivery mode and optional addendum. The addendum guides the destination agent, not the preparation request. Plain `/baton` still carries the last response without requesting a summary; `pass` is now reserved as the leading subcommand.

Start Pi with `--baton-pass-file <path>` to replace the preparation request with a UTF-8 file's contents. Relative paths resolve against the session working directory; the file is reread each time. Missing, unreadable, or blank overrides prevent preparation. This flag is separate from `--baton-file`, which prefixes the handoff in the destination session.

Preparation is summary-only: tool calls are blocked and cancel the pass. Aborted, failed, truncated, or empty responses do not replace the session. Human input, session shutdown, tree navigation, or queued messages also cancel the pending pass. A second baton request during preparation is rejected. `/baton:disable` cancels preparation and aborts its run as well as disabling automatic baton.

## Tool (default: submit)

```js
baton({})
baton({ addendum: "Continue implementing the tests." })
baton({ mode: "stage", addendum: "Wait for more requirements." })
baton({ mode: "edit" })
```

The `mode` parameter replaces the previous `submit` boolean. Addenda are optional in every mode and have no artificial length limit or truncation; surrounding whitespace is trimmed. Normal model context limits still apply.

Automatic baton explicitly requests `-m submit` so it continues work rather than adopting the human command's quiet default. Startup threshold flags and `/baton:disable` and `/baton:enable` are unchanged; see [baton-idle.md](./baton-idle.md).

Stage uses normal Pi session persistence, just like `/tell`. It does not retain the full old conversation—only the selected response and optional prefix/addendum. Session persistence must be enabled to recover it after exit.

Run `/reload` where the baton extension is installed to load changes. Tests: `node --test baton.test.js baton-idle.test.js tell.test.js`.
