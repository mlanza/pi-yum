# Subagent launch notes

This repo's subagent launcher has a shell detail worth remembering:

- On Windows, interactive-mode bootstrap uses PowerShell.
- On macOS, it now prefers `zsh` when available so `.zshenv` is loaded.
- Non-PowerShell interactive-mode shells hand back to an interactive shell after Pi exits, so the pane stays open.
- You can force the shell with `SUBAGENT_INIT_SHELL=pwsh|zsh|bash|sh`.

## Naming during launch

CLI: `subagent launch --dubbed "@Devon" --dubbed Developer --prompt "Review the code"`

Tool: `{"dubbed": ["@Devon", "Developer"], "prompt": "Review the code"}`

These names appear on the Herdr tab, distinct from the stable agent name set with `name`. Both prepend `dubbed '@Devon' 'Developer'` as the first bootstrap command, before any supplied bootstrap commands. Names are shell-quoted as literal arguments. An omitted or empty array adds nothing; blank names are rejected. With `dissolve`, setup still runs in the same shell before Pi, but no shell remains open after Pi exits. POSIX shells replace themselves with Pi using `exec`; PowerShell invokes Pi and exits with its exit code. Without setup, `dissolve` launches Pi directly.

For the full extension contract, see:

- `subagent/.pi/extensions/subagent/README.md`
- `subagent/SUBAGENTS.md`
