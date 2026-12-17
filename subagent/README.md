# Subagent launch notes

This repo's subagent launcher has a shell detail worth remembering:

- On Windows, interactive-mode bootstrap uses PowerShell.
- On macOS, it now prefers `zsh` when available so `.zshenv` is loaded.
- Non-PowerShell interactive-mode shells hand back to an interactive shell after Pi exits, so the pane stays open.
- You can force the shell with `SUBAGENT_INIT_SHELL=pwsh|zsh|bash|sh`.

## Ended terminal cleanup

Sweep is no longer a subagent CLI command or Pi tool. Use the standalone `sweep`
command in `../cmds/bin` to remove finished/failed core terminal records, with
JSONL metadata and retained terminal-history receipts. It is silent with no work
and leaves live shells alone. Use `sheep` to give live strays Herdr App panes.
Reload Pi extensions to remove the old `subagent_sweep` registration.

## Naming during launch

CLI: `subagent launch --tabname "@Devon" --tabname Developer --prompt "Review the code"`

Tool: `{"tabname": ["@Devon", "Developer"], "prompt": "Review the code"}`

These names appear on the Herdr tab, distinct from the stable agent name set with `name`. Names are shell-quoted as literal arguments. An omitted or empty array adds nothing; blank names are rejected. With `dissolve`, setup still runs in the same shell before Pi, but no shell remains open after Pi exits. POSIX shells replace themselves with Pi using `exec`; PowerShell invokes Pi and exits with its exit code. Without setup, `dissolve` launches Pi directly.

For the full extension contract, see:

- `subagent/.pi/extensions/subagent/README.md`
- `subagent/SUBAGENTS.md`
