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
