# subagent-list

Convenience wrapper for `subagent list`.

## Usage

```bash
subagent-list [--parent[=id]] [--self] [--since <cursor>] [--active] [--inactive] [--hidden] [--status <status>]... [--descendants] [--json]
```

If `--parent` is omitted, the command lists everything.
If `--parent self` or `--self` is used, it lists children of the current session.
