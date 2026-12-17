# Subagent

Pi extension for **Herdr App** subagent orchestration.

## Management boundary

All launches reserve and stamp `labels.subagent='true'`, including bootstrap,
background, interactive and batch modes. Supplied labels cannot override the
marker. Lists and all inspection/session/lifecycle/visibility commands reject
unmarked targets, including self/default inspection. `status.app` describes the
runtime only; manually started Pi and legacy terminals stay excluded.

`subagent_adopt({id})` / `subagent adopt <id> --agent` explicitly opts an existing
terminal in, idempotently setting the marker and accounting relationship labels.
As with launch, omitted `parent` means peer; explicit `parent` means owned child.
Optional `name` and `labels` supply launch-style bookkeeping. Accounting labels
govern subagent listing and reported ownership without changing the core parent.
It does not launch, attach or alter the running process. This is the sole unmarked-target
exception. Parent and caller relationship resolution may reference unmarked
terminals. Every CLI command accepts `--agent`.

## Visual contract

Owned adoption must also show the child indented beneath its accounting parent;
peer adoption removes former nesting. Shared `ownership.js` logic is used by
launch, adoption, management scopes and the App adapter. Native-parent-only App
layouts cannot fulfill this contract through labels alone. See
[`visual-ownership.md`](../../../visual-ownership.md) for clone-based integration
and screenshot verification. Core parent/process lifetime remains unchanged.

## Scope

- This is **not** for the `herdr` CLI/TUI.
- It supports observable subagents in Herdr App.
- `bootstrap` accepts an ordered array of shell commands (CLI: repeat `--bootstrap <command>`; formerly `--init`). Commands run in one shell before Pi: PowerShell with profiles on Windows, `zsh` on macOS when available, otherwise `sh`; `SUBAGENT_INIT_SHELL` can force `pwsh`, `zsh`, `bash`, or `sh`. Set `noProfile: true` (CLI: `--no-profile`) for a clean PowerShell shell. Visible launches hold bootstrap behind a startup gate until the shell's pane/tab and initial tab name are confirmed; tab-aware bootstrap commands can then rename their own tab without being overwritten by presentation. Background launches release the gate after terminal bookkeeping, without creating a tab. Environment, shell state, and cwd changes carry into Pi; failure stops later commands and Pi. Interactive-mode non-PowerShell shells hand back to an interactive shell after Pi exits so the pane stays open. Commands must finish, not start an interactive program. This supports both interactive-mode and batch launches. Workspace placement uses the requested launch cwd, not a cwd changed by bootstrap. `tabname` (CLI: repeat `--tabname <name>`) supplies names shown on the Herdr tab. With `dissolve: true`, setup still runs in the same shell, but no shell stays open after Pi exits: POSIX replaces the shell with Pi; PowerShell invokes Pi and exits with its status. Without bootstrap, dissolve invokes Pi directly.
- `prompt` is required only when `submit` is `true`. Use `{ mode: "interactive", submit: false }` (interactive is the default) without a prompt for an empty standby agent: no generated instructions and no model turn.
- `submit` defaults to `true`: a worker-local startup extension submits the prompt through Pi's native `sendUserMessage`. `submit: false` puts the same prompt in the editor through `setEditorText`, without submitting, and requires interactive mode (the default). This preserves punctuation, Unicode and whitespace without terminal key-name parsing or reliance on custom keybindings.
- The launcher waits for the startup extension to acknowledge the requested delivery mode before reporting success. Acknowledgments are published by atomic rename, preventing empty/partial JSON reads; the reader also retries legacy partial writes within a bounded timeout. Prompt files are removed after acknowledgment; reload does not redeliver the task.
- `subagent` launches batch (one-shot) or interactive work; interactive is the default. Omit `parent` for an independent peer; supply the owner's Herdr terminal address/name (not a Pi session ID) for an owned child.
- Keep-mode peers launch with `--no-parent`; children launch with explicit `--parent`. Peers have no ownership labels or parent-reporting instructions and are excluded from child/descendant lists. Global discovery still includes peers.
- One-shot work still returns output directly and exits; omitted `parent` adds no ownership metadata.
- Ownership label keys `parentId` and `subagent.parentId` are reserved and cannot be supplied through `labels`.
- `subagent_agent` lets a session identify itself before interrupt/kill/rm.
- `subagent_list` lists marked subagents by default; child scopes, active state, cursor and hidden status compose with AND. CLI equivalents are `--parent`, `--self`, `--active`, `--since`, and `--hidden`; `--descendants` expands each child scope. Hidden means no pane in the current App roster, not just missing labels; an unselected space/tab is still visible. An unavailable roster is an error for hidden filtering.
- Keep-mode auto-injects the intercom-aware instructions needed for reviewable work.
- All workers, including one-shots, are registered as Herdr core terminals. Workspace tabs must remain homogeneous: presentation groups workers by the workspace name (the resolved `cwd`'s final folder name), rather than accepting a differently named space with a stale matching folder. It prefers a local space matching name and folder, then name alone, then an unnamed space matching the folder; otherwise it creates a named space. Each worker gets its own tab. Name-only matching accommodates stale folder settings, but projects sharing a folder basename remain ambiguous. It verifies the worker has a pane before reporting success. New spaces use `focus: false`; worker launches never explicitly select a space/tab or focus a pane, so presentation does not pull the user away from their current work.
- A new space needs a temporary initial terminal; its placeholder tab is closed only after the worker's tab is confirmed.
- `background=true` explicitly skips App placement and pane creation. `--no-notify` controls parent notes, not visibility.
- Launches use a per-cwd filesystem lock across Pi extension processes. A crashed launcher can leave a stale lock; timeout reports its path instead of silently bypassing it.
- One-shot output is captured directly from the worker process, not scraped from its pane. Its terminal stays available for review.
- `pi-intercom` is a runtime dependency for interactive-mode sessions.

## Paths

`paths.ts` supplies shared normalization for launch cwd, space matching, locks, session matching and displayed paths. Windows output uses backslashes and uppercase drive letters; Windows comparison is case-insensitive and normalizes separators, dot segments and trailing separators. POSIX paths keep forward slashes and case-sensitive comparisons. Home abbreviations use the same normalization and check directory boundaries. Symlink/junction aliases are not resolved.

## Tools

- `subagent` — launch a batch or interactive subagent
- `subagent_adopt` — explicitly mark an existing terminal for management, with launch-style parent/peer accounting, without launch/attach/core-parent changes
- `subagent_env` — show the key environment knobs, a yes/no status, a short note, and the default without exposing values
- `subagent_agent` — inspect the current session before lifecycle actions
- `subagent_list` — list subagents, optionally narrowing to children
- `subagent_session` — inspect the latest matching subagent session record and transcript by id/session/terminal id; the transcript must be derived from Pi session JSON/JSONL, not terminal screen text or `hc read`
- `subagent_rm` — explicitly remove a finished subagent artifact
- `subagent_interrupt` — request graceful shutdown
- `subagent_kill` — force termination immediately

## Location

Place under `.pi/extensions/subagent/` so Pi can auto-discover it in a trusted project.
