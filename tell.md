# tell

`/tell <text>` adds text to the current Pi session without asking the agent to respond.

```text
/tell The app uses React and PostgreSQL.
/tell Keep the existing public API unchanged.
/tell I will provide the requirements next.
```

When ready, submit an ordinary prompt:

```text
Using the statements above, propose an implementation plan.
```

Everything after `/tell` is stored as a visible custom context message. Multiline text is supported (use Shift+Enter for newlines); the extension preserves the arguments Pi passes it without further trimming or template expansion. Blank submissions show usage instead.

## Loading

This repository enables `tell.js` in `.pi/settings.json`. Run `/reload` in Pi to load it.

For use in all projects, add `D:/pi-yum/tell.js` to the `extensions` array in `~/.pi/agent/settings.json`, or install the file in `~/.pi/agent/extensions/`. Avoid loading it both globally and locally, which registers duplicate commands.

## Behavior and limits

- Uses `pi.sendMessage(..., { triggerTurn: false })`, not `sendUserMessage()`.
- While idle, adds the message without starting a model call. Future prompts include the statements in model context.
- While busy, Pi defers appending it until the current turn ends, rather than steering or requesting a follow-up. It does not pause an already-running agent or prevent that agent from seeing the statement in a later naturally occurring turn.
- Uses Pi's normal session persistence; there is no separate notes file. Session persistence must be enabled for recovery after exiting. Normal branching and compaction rules still apply.
- This protects submitted statements, not unsent editor drafts, and does not diagnose disappearing editor text.
- Text-only command; attached images are not captured.

## Tests

```sh
node --test tell.test.js
```

Tests cover registration, visible context messages, explicit turn suppression, multiline preservation, ordered submissions, busy-session options, blank input, and headless use. They mock the Pi extension API; runtime persistence and streaming behavior rely on Pi's API contract.
