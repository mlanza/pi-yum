# Subagent launch notes

This repo's subagent launcher has a shell detail worth remembering:

- On Windows, interactive-mode bootstrap uses PowerShell.
- On macOS, it now prefers `zsh` when available so `.zshenv` is loaded.
- Non-PowerShell interactive-mode shells hand back to an interactive shell after Pi exits, so the pane stays open.
- You can force the shell with `SUBAGENT_INIT_SHELL=pwsh|zsh|bash|sh`.

## Management ownership

CLI and tool launches reserve and set `labels.subagent='true'`, including bootstrap,
background, interactive and batch launches. Caller labels cannot override it.
Only marked terminals appear in lists or may be inspected, read, interrupted,
killed, shown, hidden or removed (including self/default targets). `status.app`
only describes the running application; manual Pi sessions are not subagents.

Opt an existing terminal in explicitly with `subagent adopt <id> --agent` or
`subagent_adopt({id: '<id>'})`. As with launch, omitted `parent` means peer;
explicit `parent` records an owned child. Adoption idempotently sets the marker
and accounting relationship labels, without launch, attachment, core-parent or
runtime changes. Optional `name` and `labels` also follow launch bookkeeping. Existing manual/legacy
terminals remain excluded until adopted. Parent/caller references can still be
unmarked; authorization applies to the managed target, not its relationships.
Every CLI command accepts the universal `--agent` bookkeeping flag.

## Visual ownership

Adoption also requires App hierarchy synchronization: children indent beneath
their accounting parent and peers lose former nesting. Launch/adopt and the App
adapter share ownership logic in `ownership.js`; `visual-ownership.js` feeds the
App's existing tree renderer without changing core parent or process lifetime.
The active layout needs this adapter; labels alone are not visual success.
See [visual-ownership.md](visual-ownership.md) for safe clone-based integration,
verification and rollback. The verified personal layout on this machine is
`subagent-kolczyk`, using the `subagent-agents` mod.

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
