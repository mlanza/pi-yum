# Automatic idle baton

Baton merges built-in TOML defaults, home `baton.toml`, local `baton.toml`, then an optional `pi --baton-config ./baton.toml` file, in that priority order. Each file supplies overrides; section keys merge individually. Missing home/local files are normal; invalid files or missing explicit files report errors. Both sections default to `enabled = true`; set `enabled = false` in a section to disable its inherited limits without discarding them. See [baton.md](./baton.md) for the complete schema and content-file settings.

```toml
idle = 30

[warn]
percent = 72
# tokens = 90000

[interrupt]
percent = 76
# tokens = 95000
```

These are direct boundaries: usage must be strictly greater than a configured value. Either percentage or token usage can trigger each behavior. Unknown usage does not trigger it. There are no derived margins. Warning and interrupt limits are optional; interrupt-only configurations are supported. With neither table configured, automatic watching is inactive.

Watching starts only after submitted human input (interactive or RPC). Extension-generated input does not rearm watching. Idle checks default to 30 seconds; checks also occur immediately when an agent settles. Nonempty editor text and pending messages postpone passing. Startup notices describe configured warning and interrupt boundaries.

Crossing a warning boundary while ready starts a 10-second grace period: `Passing baton in 10 seconds. Press Esc to cancel, /baton:disable to disable.` Esc or typing cancels the countdown and pauses watching until the next human prompt. Space has no special binding and is not consumed. Esc during an automatic summary aborts it and prevents replacement.

After the grace period, readiness and usage are checked again. If still eligible, the extension requests one summary-only response. Only a successful complete textual response triggers `/baton -m submit` with continuation instructions. The fresh session resumes outstanding work, or reports status and waits if nothing remains or human input is required. Failed, aborted, truncated, or tool-calling summaries do not trigger replacement.

Interrupt boundaries take precedence at lifecycle checks: exceeding either cancels automatic activity, aborts, and disables automatic baton for that session without creating a fresh session. This is not continuous streaming monitoring. Hard-stop disablement is not persisted across a reload.

`/baton:disable` explicitly disables automatic baton for the current session, persists that choice across reload/resume, cancels timers, and aborts automatic summary preparation but not ordinary work. `/baton:enable` reenables watching when boundaries are configured. Manual baton remains available.

Timers and terminal subscriptions are cleared on shutdown. Automatic configuration is read at session startup; use `/reload` after changing thresholds. The old individual startup flags are replaced by `--baton-config`.

Tests: `node --test baton-config.test.js baton.test.js baton-idle.test.js` (mocked lifecycle; live TUI replacement is not covered).
