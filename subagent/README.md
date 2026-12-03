# Subagent launch notes

This repo's subagent launcher has a shell detail worth remembering:

- On Windows, keep-mode init uses PowerShell.
- On macOS, it now prefers `zsh` when available so `.zshenv` is loaded.
- Non-PowerShell keep-mode shells hand back to an interactive shell after Pi exits, so the pane stays open.
- You can force the shell with `SUBAGENT_INIT_SHELL=pwsh|zsh|bash|sh`.

For the full extension contract, see:

- `subagent/.pi/extensions/subagent/README.md`
- `subagent/SUBAGENTS.md`
