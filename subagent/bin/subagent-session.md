# subagent-session

Convenience wrapper for `subagent session`.

## Usage

```bash
subagent-session <id> [--head <n>] [--tail <n>] [--since <cursor>] [--format entries|messages|tree] [--json]
```

This command prints a filtered transcript for the specified subagent session. At least one of `--head`, `--tail`, or `--since` is required. The transcript must be derived from the Pi session JSON/JSONL, not from terminal screen text or `hc read`.
