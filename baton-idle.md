# Automatic idle baton

Optional `--baton-file ./some/file/path.md` prepends that file's contents to every handoff (manual or automatic, staged, submitted or editable), followed by a blank line. Relative paths resolve against the current session working directory. The file is read at handoff time; if it cannot be read, an error is displayed and the session is not replaced.

Launch Pi with one or both optional thresholds:

```sh
pi --baton-idle 30 --baton-percent 60 --baton-tokens 60000
```

`--baton-idle` defaults to 30 seconds. Thresholds have no defaults; without either, automatic baton is disabled. All values must be positive numbers. Either threshold being strictly exceeded triggers the handoff; unknown usage does not trigger it.

Watching starts only after submitted human input (interactive or RPC), with the idle timer starting after the agent settles. Background events and extension-generated input do not rearm watching. Nonempty editor text prevents a handoff.

When enabled, a warning appears at session startup (including reloads and fresh sessions), stating the configured idle time and threshold trigger(s). For example: `⚠️ Baton will pass automatically after about 7 seconds of idleness if context > 60% or > 60000 tokens.` Values reflect the actual launch flags. The emoji supplies the warning marker without a duplicate `Warning:` prefix. No startup warning appears when automatic baton is disabled.

After the idle check passes, one warning gives a 10-second grace period: `Warning: Passing baton in 10 seconds.  Press Esc to cancel, /baton:disable to disable.` (Pi supplies the `Warning:` prefix). Esc cancels the handoff, displays `Automatic baton cancelled.`, and pauses watching until the next submitted human prompt. Typing during the warning also cancels it and continues into the editor. Space has no special binding and is not consumed. Esc during an automatic summary aborts it and prevents replacement; Esc also retains Pi's normal abort behavior.

`/baton:disable` disables automatic baton for the remainder of the current session and displays `Automatic baton disabled for the remainder of this session.` Subsequent prompts do not reenable it, and the disabled state survives `/reload` and resuming that session. It cancels pending timers and aborts an automatic summary in progress, but does not abort ordinary agent work or replace the session. Manual `/baton` remains available. Shift+Esc is no longer registered.

After the grace period, the extension requests a single summary-only response. It remains visible in the original session history. Only a successful, complete textual response can trigger `/baton -m submit` with continuation instructions; the fresh session submits the summary immediately and resumes outstanding work (or reports status and waits if nothing remains or human input is required). Aborted, failed, truncated, or tool-calling summaries do not trigger replacement.

Timers and terminal subscriptions are cleared on session shutdown. These flags are launch parameters: restart Pi with them to enable the feature. `/reload` loads code changes but does not add new launch arguments.

Tests: `node --test baton.test.js baton-idle.test.js` (mocked extension lifecycle; live TUI replacement is not covered).
