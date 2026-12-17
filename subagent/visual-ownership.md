# Visual ownership integration

Adopted children must appear under their accounting parent in the Herdr App
Agents list; peers must not retain former nesting. This is part of the adoption
contract, not a separate cosmetic promise.

## Shared logic

- `ownership.js`: `ownershipLabels(parentId)` is used by CLI/tool launch and
  adoption. `accountingParent(record)` is used by management scopes and visuals.
- `visual-ownership.js`: `visualOwnership(terminals())` projects the accounting
  relationship into the same `parent` field the App's existing tree renderer
  consumes. It never mutates original records or changes process lifetime.
- Marked child/peer labels are authoritative. Ordinary terminals and older
  launches retain native parenting. Remote local IDs are qualified when their
  corresponding parent exists; cycles are cut to prevent infinite UI recursion.

The current herdr-core schema has no reparent API. Launch supplies a native
parent; adoption supplies labels, so the App needs this small adapter. This
changes visual/accounting ownership only, not core notifications or child waits.

## Safe App integration

Read `~/.config/herdr-app/AGENTS.md` and any `AGENTS.local.md` first. Shipped mods
are read-only and replaced on startup. Clone before editing; do not replace the
person's original layout. Record the active layout with `herdr-app status`.

1. Clone the active layout with `herdr-app do layout.clone` and a fresh name.
   This switches to the clone and preserves that layout's choices.
2. Clone its Agents mod with `herdr-app do mod.clone` and a fresh name.
3. Copy `ownership.js` and `visual-ownership.js` into the cloned mod directory.
4. In the clone, add:
   ```js
   import { visualOwnership } from './visual-ownership.js';
   ```
   Replace the tree's `const all = terminals();` with:
   ```js
   const all = visualOwnership(terminals());
   ```
   Keep existing row/tree/fold/pin/click logic intact. The same adapter works for
   the shipped `agents/main.js` and `sheet-side/agents.js` consumers.
5. Run `herdr-app check <cloned-mod-directory>`. Then change only the cloned
   layout's Agents block `content.mod` to reference the cloned mod.
6. Inspect `herdr-app status` for errors and `herdr-app shot <file.png>` for the
   actual child indentation. Verify an expanded/unfolded/unpinned family;
   collapsed rails and intentionally pinned rows retain the App's behavior.

A native-parent-only layout cannot satisfy visual synchronization, even though
CLI listing is correct. Report this limitation rather than claiming success.

## This machine

Verified on 2026-12-17:

- Original layout: `main-kolczyk` (unchanged).
- Personal compatible layout: `subagent-kolczyk`.
- Personal compatible Agents mod: `subagent-agents`.
- `t9b` (half-baked) is visually nested beneath `t98` (subagent-ownership).
- Mod check passes and App status has no errors; screenshot confirms the tree.
- Core parent and running processes remain unchanged.

Rollback: `herdr-app do layout.switch '{"name":"main-kolczyk"}'`.
The original layout and shipped mods are the recovery path. Personal clones
persist across App updates; to update the adapter, copy both shared JS files and
rerun the mod check and screenshot verification.
