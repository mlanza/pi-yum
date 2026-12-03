# Subagent

Pi extension for **Herdr App** subagent orchestration.

## Scope

- This is **not** for the `herdr` CLI/TUI.
- It supports observable subagents in Herdr App.
- `subagent` launches one-shot or keep-mode work.
- `subagent_agent` lets a session identify itself before interrupt/kill/rm.
- `subagent_list` lists everything by default and can narrow to children of the current session or a supplied parent.
- Keep-mode auto-injects the intercom-aware instructions needed for reviewable work.
- Keep-mode launches through Herdr-visible `hc run --bg --outlive-parent --keep` and then sends the task prompt into that terminal.
- `background=true` uses the same launcher but suppresses Herdr-visible presentation with `--no-notify`.
- `pi-intercom` is a runtime dependency for keep-mode sessions.

## Tools

- `subagent` — launch a one-shot or keep-mode subagent
- `subagent_agent` — inspect the current session before lifecycle actions
- `subagent_list` — list subagents, optionally narrowing to children
- `subagent_session` — inspect the latest matching subagent session record and transcript by id/session/terminal id; the transcript must be derived from Pi session JSON/JSONL, not terminal screen text or `hc read`
- `subagent_rm` — explicitly remove a finished subagent artifact
- `subagent_interrupt` — request graceful shutdown
- `subagent_kill` — force termination immediately

## Location

Place under `.pi/extensions/subagent/` so Pi can auto-discover it in a trusted project.
