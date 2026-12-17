# subagent

Subagent inspection commands. The CLI runs on Deno and uses Cliffy for every command's parsing, validation and help, plus Cliffy Table for list output. The Pi extension still runs inside Pi.

`subagent --help` shows the command family; `subagent list --help` (and each other subcommand) shows only that command's options and examples. Invalid options, arguments, integer counts and transcript formats return a nonzero exit code.

## Running the CLI

Deno must be on `PATH`. From this repository, run `./subagent/bin/subagent --help`, or add `subagent/bin` to `PATH` to use `subagent --help`.

The shared launcher grants file-read/write, environment, subprocess, and native home-directory lookup (`--allow-sys=homedir`) permissions. Every convenience entry point delegates to it. It uses `--no-config --no-lock` so unrelated Deno configuration in the current directory does not affect the CLI. No Bun runtime is required.

## Ownership boundary

Every CLI command accepts `--agent`. Launch reserves and sets
`labels.subagent='true'`; supplied labels cannot override it. Lists and all
terminal-targeting commands (including self inspection and session reads) accept
only marked terminals. `status.app` is runtime information, not ownership.
Manual Pi and legacy/bootstrap terminals are excluded until explicitly adopted.

`subagent adopt <id> --agent` is the sole exception: it sets the marker and
accounting relationship labels idempotently. Like launch, omitted `--parent`
means peer and explicit `--parent <owner>` means owned child; optional `--name`
and repeatable `--label` provide bookkeeping. This changes subagent accounting,
not the core parent, and does not launch, attach or touch its runtime. Parent and caller relationships may refer to
unmarked terminals; only the managed target requires the marker.

## Commands

- `subagent list [--parent[=id]] [--self] [--since <cursor>] [--active] [--inactive] [--hidden] [--status <status>]... [--descendants] [--json]` — lists marked subagents unless narrowed by `--parent` or `--self`
- `subagent agent [--self] <id> [--json]`
- `subagent session <id> [--head <n>] [--tail <n>] [--since <cursor>] [--format entries|messages|tree] [--json]` — requires at least one of `--head`, `--tail`, or `--since`; output is derived from Pi session JSON/JSONL, not terminal screen text or `hc read`
- `subagent interrupt <id> [--reason <text>] [--json]`
- `subagent kill <id> [--reason <text>] [--json]`
- `subagent rm <id> [--json]`
- `subagent adopt <id> [--parent <owner>] [--name <name>] [--label key=value]... [--json]` — explicitly mark an existing terminal for subagent management
- `subagent show <id> [--json]` / `subagent hide <id> [--json]` — change a marked terminal's App visibility

## List filters

Filters are combined with **AND**: each enabled filter narrows the previous result.

- `--active`: live terminals only (running, waiting and idle all count).
- `--inactive`: stopped terminals only (`finished` or `failed`). Combining `--active` and `--inactive` returns no records.
- `--status <status>`: repeat to collect statuses, e.g. `--status finished --status failed`. Allowed values: `running`, `idle`, `waiting`, `finished`, `failed`. The status group matches any selected value; it is ANDed with other filters.
- The `VISIBLE` column reports `yes` or `no` from the current App pane roster. If the roster cannot be read, it reports `unknown`; JSON omits the unavailable `visible` value and includes `visibilityError`.
- `--hidden`: terminals without a pane in the current Herdr App roster, even if they carry stale space labels. A pane in an unselected space/tab still counts as visible. If the App roster is unavailable, hidden listing fails rather than guessing.
- `--since`: records changed after the numeric cursor.
- `--parent[=id]` and `--self`: child scopes; supplying both intersects their scopes. Cliffy's optional value uses `=`: write `--parent=self` or `--parent=t6f`; bare `--parent` means self.
- `--descendants`: expands each requested child scope to include nested children. Without a parent/self scope it does not narrow the global list.

Example: `subagent list --parent=self --descendants --active --hidden --since 12345`.

## Notes

- `subagent-list` is a convenience wrapper for `subagent list`.
- `subagent-agent` is a convenience wrapper for `subagent agent`.
- `subagent-session` is a convenience wrapper for `subagent session`.
- `subagent-rm` is a convenience wrapper for `subagent rm`.
- `subagent-interrupt` is a convenience wrapper for `subagent interrupt`.
- `subagent-kill` is a convenience wrapper for `subagent kill`.
- These wrappers are bundled under the `subagent` command family for autocomplete and discovery.
