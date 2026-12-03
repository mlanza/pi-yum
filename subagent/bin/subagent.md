# subagent

Subagent inspection commands.

## Commands

- `subagent list [--parent [id]] [--self] [--since <cursor>] [--active-only] [--descendants] [--json]` — lists everything unless narrowed by `--parent` or `--self`
- `subagent agent [--self] <id> [--json]`
- `subagent session <id> [--head <n>] [--tail <n>] [--since <cursor>] [--format entries|messages|tree] [--json]` — requires at least one of `--head`, `--tail`, or `--since`; output is derived from Pi session JSON/JSONL, not terminal screen text or `hc read`
- `subagent interrupt <id> [--reason <text>] [--json]`
- `subagent kill <id> [--reason <text>] [--json]`
- `subagent rm <id> [--json]`

## Notes

- `subagent-list` is a convenience wrapper for `subagent list`.
- `subagent-agent` is a convenience wrapper for `subagent agent`.
- `subagent-session` is a convenience wrapper for `subagent session`.
- `subagent-rm` is a convenience wrapper for `subagent rm`.
- `subagent-interrupt` is a convenience wrapper for `subagent interrupt`.
- `subagent-kill` is a convenience wrapper for `subagent kill`.
- These wrappers are bundled under the `subagent` command family for autocomplete and discovery.
