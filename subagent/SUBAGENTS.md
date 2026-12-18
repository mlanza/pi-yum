# SUBAGENTS.md

## Purpose
Define the subagent orchestration model for Pi **through the Herdr App**.

This is **not** a Pi TUI design.
It is a design note for a Pi extension that makes subagents **observable**, **communicative**, and **reviewable in Herdr App**.  This is different from `herdr` the CLI/TUI. Don't confuse the two.

## Management marker

The management boundary is exactly `labels.subagent='true'`. All CLI/tool spawn
paths set this reserved marker; caller labels cannot override it. Lists include
only marked terminals, and every terminal-targeting inspect, session, lifecycle
and visibility operation checks the marker before side effects or transcript
reads, including self/default targets. `status.app` is runtime information, not
ownership. Manual Pi and older bootstrap spawns remain excluded until adopted.

Subagent deliberately manages only its own goods; it is not a general terminal
manager. Limited visibility and ownership are intentional, not runtime discovery
heuristics.

`subagent_adopt({id})` and `subagent adopt <id> --agent` are the explicit,
human-directed adoption exception:
resolve an existing (possibly unmarked) terminal and set `subagent=true` plus
its subagent accounting relationship, idempotently. Parameters follow spawn:
omitted `parent` means an independent peer; explicit `parent` resolves the owner
terminal and means an owned child. Optional `name` and `labels` provide the same
bookkeeping. Reserved marker and relationship metadata cannot be forged through
labels. Accounting uses `subagent.relationship=peer|child` and, for children,
`subagent.parentId`; peer adoption clears stale accounting parent metadata.
These labels govern subagent lists and reported parent identity, without changing
the core terminal's parent, spawning, attaching or altering its runtime.
Parent/caller references are relationships, not managed targets, and may be
unmarked. The universal `--agent` CLI flag is accepted by every command.

## Visual ownership contract

Adoption must synchronize the App's hierarchy as well as accounting. An owned
child appears indented beneath its requested parent in the expanded Agents list;
a peer does not remain nested beneath a former parent. Re-adoption with a new
parent moves the visual relationship; repeated identical adoption is idempotent.
Existing fold/rail/pin behavior still applies: verification uses an expanded,
unfolded, unpinned family. This must not spawn, restart, attach, move a pane,
select a workspace/tab or change process lifetime.

Spawn and adoption share `ownershipLabels` in `ownership.js`. Management scopes
and the visual projection share `accountingParent`: explicit ownership labels on
marked terminals are authoritative; native core parent remains the fallback for
ordinary terminals and older spawns. `visual-ownership.js` projects this parent
into the App's existing tree renderer without mutating core records, qualifies
local parent IDs on remote machines, and cuts cycles defensively.

The current core API has no reparent operation. Therefore this contract requires
a compatible App consumer; label updates alone do not establish visual success.
Use a personal cloned mod/layout, never edit shipped mods. See
[`visual-ownership.md`](visual-ownership.md) for integration and rollback. Verify
both accounting and a real App screenshot after integration. Do not announce
visual synchronization when the active layout still uses a native-parent-only
consumer; report that missing integration explicitly.

## Core idea

Subagents should not disappear the moment they finish.

The system should support two spawn modes, plus an explicit presentation toggle:

### 1. One-shot mode
- Spawn with `-p`
- The subagent completes its work and exits
- No intercom coordination is required
- Best for disposable, print-and-done tasks

### 2. Long-lived mode
- Spawn interactively (the default `--mode interactive`)
- The subagent receives ownership instructions; pi-intercom supplies its own usage guidance. Owned children receive their parent's Herdr terminal address, a reporting/clarification duty, and a reminder to resolve that address to a Pi session before contacting it. Peers follow the task's coordination instructions.
- The subagent stays around after completion
- A human can inspect the finished work later in **Herdr App**
- Best for reviewable, observable, human-in-the-loop work

### 3. Presentation toggle
- `background?: boolean`
- Default: `false`
- `false` = present the subagent visibly in Herdr App when applicable
- `true` = spawn without Herdr-visible presentation
- This is independent of `mode`

## Subagent tools

Keep the control surface simple. The extension should expose only the few tools needed for spawning, inspecting, self-identifying, and removing observable subagents.

### 1. `subagent_spawn`
Creates and starts an independent peer unless an owner is explicitly supplied.

#### Parameters
- `parent?: string`
  - Omit for an unowned peer. Interactive mode uses `hc run --no-parent`, without ownership labels or parent-reporting instructions.
  - Supply the owner's Herdr terminal address/name explicitly for an owned child; Pi session IDs are not terminal addresses. `"self"` is not accepted. The caller's own tid is resolved best-effort internally (`HC_TERMINAL_ID`, then `hc` inference) and reported as `callerTid` on every spawn result; if it cannot be resolved, `callerTid` is absent and the spawn still succeeds.
  - Explicit ownership uses `hc run --parent <terminal>` and child/descendant listing follows that terminal relationship.
  - One-shot work still returns output directly and exits; omitted parent records no owner but does not detach the short-lived OS process.
  - Ownership label keys `parentId` and `subagent.parentId` are reserved.
- `name?: string`
  - Optional stable display name.
  - If omitted, the system may generate one.
- `cwd?: string`
  - Working directory for the child.
  - Defaults to the caller’s current working directory.
  - Keep workspace tabs homogeneous: workers for the same workspace belong together, not in another workspace merely because its folder setting happens to match. The workspace name is the target cwd's final folder name. Prefer a local space matching both name and folder, then its name, then an unnamed space matching its folder; otherwise create a named space with `focus: false`. A differently named space is never selected solely by folder. Name-only matching accommodates stale space folder settings; identical folder basenames in different projects remain ambiguous. Do not focus worker panes or select their tabs/spaces; leave the person's current work in the forefront. Confirm the worker pane before reporting success.
- `prompt?: string`
  - Initial task prompt.
  - Required when `submit` is `true` (the default).
  - Optional when `submit` is `false`; an omitted or blank prompt leaves the editor empty with no generated instructions.
- `submit?: boolean`
  - Defaults to `true`: submit the instructions through Pi's native message API to begin the task.
  - `false` stages the instructions through Pi's editor API without submitting; requires interactive mode (the default).
  - For an empty standby agent, use interactive mode (the default), `submit: false` and omit `prompt`.
- `mode?: "interactive" | "batch"`
  - Default: `"interactive"` = long-lived/reviewable form; the session stays available after its initial task.
  - `"batch"` = self-closing one-shot form that waits for completion and returns output directly.
  - If `prompt` is omitted, `mode` must be `"interactive"`.
  - CLI: `--mode <mode>`.
- `dissolve?: boolean`
  - Default: `false`: run inside a shell. In interactive mode, the same shell remains interactive after Pi exits; bootstrap environment, cwd, variables, and functions stay in that shell. Print-mode still exits and returns captured output.
  - `true`: leave no shell open after Pi exits. With `bootstrap`, run setup in the same shell first, then replace it with Pi on POSIX or invoke Pi and exit with its status on PowerShell. Without bootstrap, invoke the harness directly.
  - Direct invocation opts out of shell-side startup gating; Herdr presentation and Pi startup acknowledgment still occur.
  - CLI: `--dissolve`.
- `model?: string`
  - Model pattern or ID for the Pi harness (e.g., `"opencode-go/claude-haiku-5-5"` or `"gemini-4-argon"`). Blank values are rejected.
  - CLI: `--model <pattern>`.
- `thinking?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"`
  - Thinking effort level for the Pi harness.
  - CLI: `--thinking <level>`.
- `terms?: string[]`
  - Notebook term names to preload via `nt` bootstrap (`--terms <jsonArray>`). Omitted or empty arrays add nothing; blank term entries are rejected.
  - CLI: repeat `--term <name>`, e.g. `--term What --term "Two words"`.
- `args?: string[]`
  - Extra harness argv elements, in order, appended after synthesized `--model`, `--thinking`, and `--terms` flags. Not shell bootstrap; each string remains one argument through shell and direct spawns, in interactive and batch modes. Empty strings are allowed; omitted/empty arrays add nothing.
  - Example: `args: ['--terms', '["What","Not"]']`.
  - CLI: repeat `--arg <value>`. Use `--arg=--terms` for flag-like values. PowerShell example: `subagent spawn --prompt 'Wait.' --harness nt --arg=--terms --arg='["What","Not"]'` (the harness must remain Pi-compatible).
- `harness?: string`
  - Pi-compatible executable name or path, shared by the extension and CLI (`--harness <executable>`).
  - Defaults to `SUBAGENT_PI_BINARY` when set, otherwise `pi`. An explicit value wins; blank values are rejected.
  - This selects an executable, not a new agent protocol: Pi CLI flags and the startup-extension protocol remain required.
- `tabname?: string[]`
  - Names shown on the Herdr tab, distinct from the stable agent name.
  - CLI: repeat `--tabname <name>`. Empty arrays add nothing; blank names are rejected.
- `bootstrap?: string[]`
  - Ordered shell commands before Pi; environment and cwd changes carry into Pi, including with `dissolve: true`.
  - CLI: repeat `--bootstrap <command>`. Windows PowerShell loads profiles by default; `noProfile: true` / `--no-profile` skips them. Unix uses POSIX sh.
- `background?: boolean`
  - Optional presentation toggle.
  - Default: `false`.
  - When `true`, the subagent should not be displayed in Herdr App.
- `labels?: Record<string, string>`
  - Optional bookkeeping metadata for Herdr/App.

#### Returns
- `id: string`
- `name: string`
- `state: "running" | "idle" | "waiting" | "finished" | "failed"`
- `keep: boolean`
- `callerTid?: string` — best-effort caller terminal id; absent when unresolvable.
- `background?: boolean`
- `visible?: boolean`
- `parentId?: string`
- `sessionId?: string`
- `terminalId?: string`
- `piSessionId?: string`
- `piSessionFile?: string`
- `intercomAlias?: string`

### 2. `subagent_agent`
Returns a single subagent with extra session details so a subagent can identify itself before taking lifecycle actions.

#### Parameters
- None

#### Returns
- `selfId: string`
- `id: string`
- `name: string`
- `state: "running" | "idle" | "waiting" | "finished" | "failed"`
- `keep: boolean`
- `callerTid?: string` — best-effort caller terminal id; absent when unresolvable.
- `background?: boolean`
- `visible?: boolean`
- `parentId?: string`
- `sessionId?: string`
- `terminalId?: string`
- `piSessionId?: string`
- `piSessionFile?: string`
- `cwd?: string`
- `displayCwd?: string`
- `labels?: Record<string, string>`

### 3. `subagent_list`
Lists subagents. Optionally narrow to the current session's children or a supplied parent.

#### Parameters
- `parentId?: string`
  - Optional parent id to list children for.
  - When omitted, lists all marked subagents.
- `self?: boolean`
  - When `true`, list children of the current session.
- `since?: string`
  - Optional cursor for incremental listing.
  - Returns changes after the given cursor when supported.
- `includeFinished?: boolean`
  - Default: `true`.
  - When `false`, only active children are returned (CLI `--active`).
- `inactive?: boolean`
  - When `true`, only stopped terminals are returned: `finished` or `failed` (CLI `--inactive`).
- `status?: SubagentState[]`
  - Match any collected display status: `running`, `idle`, `waiting`, `finished`, `failed`.
  - CLI: repeat `--status`, e.g. `--status finished --status failed`.
- `hidden?: boolean`
  - Only terminals without a pane in the current App roster. An unavailable roster is an error for this filter.
- Every filter is ANDed; the collected status group matches any selected status.
- `descendants?: boolean`
  - Default: `false`.
  - When `true`, include nested children recursively.

#### Returns
An array of subagent records with at least:
- `visible?` — current App pane membership; unknown when the roster is unavailable. CLI shows a `VISIBLE` column with `yes`, `no`, or `unknown`.
- `id`
- `name`
- `state`
- `keep`
- `parentId?`
- `sessionId?`
- `terminalId?`
- `piSessionId?`
- `piSessionFile?`
- `exitCode?`
- `reason?`

### 4. `subagent_session`
Returns the latest matching session record plus transcript data.

#### Session source of truth
- The result must be based on the **Pi session JSON/JSONL** for the agent associated with the provided address.
- Do **not** use terminal screen text, terminal history text, or any `hc read` output as the primary source.
- The command must resolve the target agent/session first, then read and project entries from its Pi session JSON.
- When available, `PI_SESSION_FILE` is the authoritative source for the current session.
- For a target address, locate the corresponding Pi session file and read its JSONL entries.
- The returned entries are derived from Pi session JSON records, not from terminal scraping.

#### Session identity linkage
- The launcher must persist a link between the terminal address and the Pi session that created it.
- The link should be stored on the terminal/agent record at spawn time, ideally as:
  - `piSessionId`
  - `piSessionFile`
- `subagent_session` must resolve the target through that stored link first.
- If the link is missing, the implementation may only fall back to the current session's `PI_SESSION_FILE` when the target is the current session itself.
- If no Pi session link can be resolved, the command should fail clearly rather than guessing from terminal output.

#### Outstanding issue
- Current shells may not expose `PI_SESSION_FILE`, so `subagent_session` can fail even for `self=true` when the current Pi session file is unavailable.
- The implementation still needs a robust, non-`hc` way to derive the live session file for the current terminal/session before JSON projection can work reliably.

#### Parameters
- `id: string`
  - Subagent id, session id, or terminal id.
- `head?: number`
  - Number of leading entries/messages to return.
- `tail?: number`
  - Number of trailing entries/messages to return.
- `since?: string`
  - Return entries after this cursor.
- At least one of `head`, `tail`, or `since` must be provided.
- A window filter is mandatory; unfiltered reads are rejected.
- `format?: "entries" | "messages" | "tree"`
  - Default: `entries`.
  - `entries` = append-order transcript data.
  - `messages` = readable conversation messages.
  - `tree` = branch/tree view if available.

#### Returns
- Latest matching session data in the requested format.
- Unfiltered reads are rejected.
- Includes the raw session record when available.
- Must include a durable cursor when possible.
- The entry list must come from JSON session records, not from terminal output.

### 5. `subagent_rm`
Explicitly removes a finished subagent artifact.

#### Parameters
- `id: string`
  - Subagent id, session id, or terminal id.

#### Preconditions
- The subagent must already be idle, finished, interrupted, or killed.
- Active/running subagents cannot be removed.

#### Returns
- `removed: boolean`
- `id: string`

### 6. `subagent_interrupt`
Requests a graceful shutdown.

#### Parameters
- `id: string`
- `reason?: string`
  - Optional human-readable reason.

#### Returns
- `id: string`
- `state: string`
- `interrupted: boolean`

### 7. `subagent_kill`
Forces termination immediately.

#### Parameters
- `id: string`
- `reason?: string`
  - Optional human-readable reason.

#### Returns
- `id: string`
- `state: string`
- `killed: boolean`

## What interactive mode means

`--mode interactive` is the default spawn mode for subagents.

It means:
- keep the subagent session around after it finishes
- preserve the visible transcript and state
- allow later human review in **Herdr App**
- keep the communication path open via intercom where possible
- when `background` is `true`, skip Herdr-visible presentation

Removal remains explicit.

Subagents should call `subagent_agent` with `self=true` before interrupt, kill, or rm so they do not act on themselves by accident.

## Communication model

`pi-intercom` is the **main communication channel** for long-lived subagents.

The tool documentation should explain that parent and child communicate through intercom.
The subagent spawn prompt should include both:
- the main task direction
- the extra instructions needed to use `pi-intercom`

That way the subagent knows:
- who it should coordinate with
- how to report progress or results
- how to remain available after finishing
- how to answer follow-up questions or requests from the parent

## Design constraints

### Must have
- Subagents are visible in **Herdr App**, not only in the Pi TUI.
- Finished subagents remain open by default in interactive mode.
- A human can inspect the work after completion in Herdr App.
- Intercom is the coordination path for long-lived subagents.
- Removal is opt-in, not automatic.

### Must not have
- Subagents that vanish immediately after completion in interactive mode.
- A design that only supports print-and-exit sessions.
- TUI-only observability.
- Hidden orchestration that leaves no inspectable artifact.

## Expected behavior

### With `--mode batch`
- Spawn the subagent using `-p`
- The agent finishes and exits normally
- No long-lived review surface is required

### With `--mode interactive` (the default)
- Spawn the subagent with ownership instructions, without duplicating pi-intercom's tool/skill guidance or explaining process lifetime
- Keep the session available after work completes
- Preserve the transcript for later inspection in Herdr App
- Allow the parent or a human to continue the conversation if needed
- If `background` is `false`, keep it visible in Herdr App; if `true`, do not present it there

## Control-surface principle

Do not add more tools unless they are clearly required for the simple parent/child model.

The current minimal surface is enough:
- `subagent_spawn`
- `subagent_adopt`
- `subagent_agent`
- `subagent_list`
- `subagent_session`
- `subagent_rm`
- `subagent_interrupt`
- `subagent_kill`

`subagent_spawn` should report how it spawned the child (command + args, plus whether it was backgrounded or visibly presented).

`pi-intercom` remains the main communication channel between parent and child, so separate send/ask tools are not required in this spec.

## Why this exists

The goal is not merely to run agents.
The goal is to let a human **see what the agents did** and, if needed, continue the conversation after the work is complete.

That means the extension needs a control surface for:
- spawning subagents
- keeping them around by default in interactive mode
- binding them to intercom
- making their work reviewable after completion in Herdr App

## Summary

The refined requirement is:

> Build a Pi extension for subagent orchestration in **Herdr App**, with two spawn modes: one-shot `-p` (`--mode batch`), or long-lived interactive mode (the default) with pi-intercom, so subagents remain inspectable after they finish.

## TODOs

- DONE [#A] Spec and validate `model`, `thinking`, and `terms` flag construction for the Pi harness in [`spawn.ts`](spawn.ts) and [`index.ts`](.pi/extensions/subagent/index.ts) #S
- DONE [#A] Wire `--model`, `--thinking`, and repeatable `--term` into CLI [`subagent.ts`](subagent.ts) and tool schema in [`index.ts`](.pi/extensions/subagent/index.ts) #S
- DONE [#B] Add unit tests covering `model`, `thinking`, and `terms` across interactive, batch, bootstrap, and dissolve spawn paths #S
- DONE [#B] Promote `model`, `thinking`, and `terms` from Proposed to the `subagent_spawn` tool parameters spec in [`SUBAGENTS.md`](SUBAGENTS.md) #XS
- DONE [#C] Add first-class `model`, `thinking`, and `terms` spawn options to the `subagent_spawn` tool and CLI #M #Elephant

