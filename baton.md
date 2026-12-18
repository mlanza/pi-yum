# Baton delivery modes

Baton creates a fresh session carrying the last textual assistant response, an optional configured preamble, and an optional addendum.

## TOML configuration

Baton layers configuration in increasing order of priority:

1. Built-in defaults, represented by a parseable TOML string.
2. `baton.toml` in the user's home directory.
3. `baton.toml` in the session working directory.
4. An optional file supplied with `--baton-config`.

Every file supplies only overrides. Root settings override individually; `[warn]` and `[interrupt]` merge by key rather than replacing the whole table. Files are loaded only once, with an explicitly supplied file applied last even if it is also a discovered file. Missing home/local files are normal; unreadable or malformed files report errors. A missing explicit file is an error.

Supply the highest-priority override file with:

```sh
pi --baton-config ./baton.toml
```

`--baton-config` replaces `--baton-file`, `--baton-pass-file`, `--baton-idle`, `--baton-percent`, `--baton-tokens`, and `--baton-interrupt-percent`. Per-invocation `--mode` / `-m` remains unchanged. An explicit path resolves against the session working directory. It supplements the other layers rather than replacing them. Configuration is read at session startup for automatic watching and at each manual baton invocation. Reload after changing automatic thresholds.

The built-in default TOML is:

```toml
idle = 30

[warn]
enabled = true

[interrupt]
enabled = true
```

Optional file paths and thresholds have no default value. Thus automatic watching is inactive until a layer supplies a threshold, despite both sections being enabled by default.

A dedicated `baton.toml` uses root-level settings and two behavior-specific tables. No `[baton]` wrapper is needed:

```toml
# Context prepended to the summary in the fresh session.
preamble-file = "standing-context.md"

# Request sent to the current agent by /baton pass.
pass-file = "prepare-summary.md"

# Idle seconds before checking automatic baton boundaries (default: 30).
idle = 30

[warn]
enabled = true
# Begin a 10-second warning, then request a summary and pass.
percent = 72
# tokens = 90000

[interrupt]
enabled = true
# Abort and disable automatic baton for this session; do not pass.
percent = 76
# tokens = 95000
```

### Content and timing

- **`preamble-file`**: UTF-8 context placed before the carried summary in the destination session. The assembled handoff is **preamble → summary → optional addendum**. Omit it for no preamble.
- **`pass-file`**: UTF-8 preparation request used by `/baton pass` in the current session. Omit it to use the built-in summary request below.
- **`idle`**: positive number of seconds before an idle automatic check; defaults to `30`. Automatic checks also occur when an agent run settles, so this is not a mandatory delay before every warning.

Content-file paths may be absolute, relative, or start with `~` (the user's home directory, or `~/…`; `~user` is not expanded). Relative paths resolve against the directory of the TOML file that supplied that particular setting, before layers are merged—not the session working directory. An inherited path therefore retains its original base directory. Content files are reread when used. An unreadable preamble prevents session replacement; an unreadable or blank pass request prevents preparation.

### Warning boundary: `[warn]`

- **`enabled`**: boolean, default `true`. Set `false` to disable warning-and-pass behavior, including inherited thresholds.
- **`percent`**: context usage percentage above which automatic baton begins its warning.
- **`tokens`**: context token count above which automatic baton begins its warning.

These are direct boundaries, not a target adjusted by a margin. Either configured limit can trigger the warning. Omitted limits are inactive; omitting both disables automatic warning-and-pass behavior.

When the session is idle, has no pending messages, and the editor is empty, crossing a warning boundary starts a visible 10-second countdown. Esc or typing cancels the countdown; `/baton:disable` disables automatic baton. At the end, readiness and usage are checked again. If still eligible, the agent is asked for a summary-only handoff. A successful summary is carried into a fresh session with **submit** delivery and instructions to continue outstanding work. Failed or aborted preparation does not replace the session.

### Hard-stop boundary: `[interrupt]`

- **`enabled`**: boolean, default `true`. Set `false` to disable hard-stop behavior, including inherited thresholds.
- **`percent`**: context usage percentage above which automatic baton aborts.
- **`tokens`**: context token count above which automatic baton aborts.

Either configured limit triggers the hard stop. Omitted limits are inactive. At an automatic lifecycle check, exceeding an interrupt boundary cancels automatic baton activity, aborts the current run, and disables automatic baton for that session. **It does not create a fresh session.** Interrupt takes precedence over warning when both boundaries are exceeded. Checks occur at lifecycle boundaries, not continuously during streaming.

Setting `enabled = false` preserves inherited limits but makes the section inactive. A higher-priority layer can set it back to `true`. Omission means inheritance, not removal; an empty table also preserves inherited settings. Individual threshold removal is not currently supported.

For example, a project can disable home-configured hard stops without repeating or discarding those limits:

```toml
[interrupt]
enabled = false
```

Each layer is checked for valid keys and value types. Cross-section relationships are checked after merging: for a metric configured in both enabled tables, its interrupt boundary must be higher than its warning boundary. Percentages must be greater than zero and at most 100; token counts must be positive integers. Invalid configuration should produce a clear error rather than silently falling back. There is no implicit margin or derived hard-stop boundary.

With the example above, context usage above **72%** begins the warning; usage above **76%** causes the hard stop instead. Neither number is calculated from another setting.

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

Set `pass-file` in `baton.toml` to replace the preparation request with a UTF-8 file's contents. Relative paths resolve against the configuration file's directory; the content file is reread each time. Missing, unreadable, or blank overrides prevent preparation. This setting is separate from `preamble-file`, which prefixes the handoff in the destination session.

Preparation is summary-only: tool calls are blocked and cancel the pass. Aborted, failed, truncated, or empty responses do not replace the session. Human input, session shutdown, tree navigation, or queued messages also cancel the pending pass. A second baton request during preparation is rejected. `/baton:disable` cancels preparation and aborts its run as well as disabling automatic baton.

## Tool (default: submit)

```js
baton({})
baton({ addendum: "Continue implementing the tests." })
baton({ mode: "stage", addendum: "Wait for more requirements." })
baton({ mode: "edit" })
```

The `mode` parameter replaces the previous `submit` boolean. Addenda are optional in every mode and have no artificial length limit or truncation; surrounding whitespace is trimmed. Normal model context limits still apply.

Automatic baton explicitly requests `-m submit` so it continues work rather than adopting the human command's quiet default. Automatic boundaries come from TOML; `/baton:disable` and `/baton:enable` remain available; see [baton-idle.md](./baton-idle.md).

Stage uses normal Pi session persistence, just like `/tell`. It does not retain the full old conversation—only the selected response and optional prefix/addendum. Session persistence must be enabled to recover it after exit.

Run `/reload` where the baton extension is installed to load changes. Tests: `node --test baton-config.test.js baton.test.js baton-idle.test.js tell.test.js`.
