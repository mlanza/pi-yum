# tldr

A Pi extension that renders long assistant replies in a deterministic crunched view.

## Load path

This repo loads the extension from `.pi/settings.json`:

```json
{
  "extensions": [
    "../file-watcher.js",
    "../tldr.ts"
  ]
}
```

Restart Pi or reload the session after changing the settings.

## Commands

### `/tldr-limit <number|off>`
Set the crunched-view word limit.

- `off`, `disable`, or `disabled` turns crunched rendering off
- a non-negative number sets the limit

### `/tldr-toggle`
Toggle between crunched and full assistant replies.

### `/tldr-status`
Show the current TLDR settings.

## Behavior

- Long assistant replies are rendered as a crunched view by default.
- The crunched view is deterministic: headings stay visible, paragraphs collapse to their first sentence, and fenced code blocks are preserved.
- `ctrl+o` toggles the active reply view between crunched and full.
- The current view state is written into session history and restored when the session reloads.
- Short replies stay unchanged.
- No model call is made for summarization.

## Configuration

Environment variables:

- `TLDR_LIMIT` — default word limit, `100` if unset
- `TLDR_ENABLED` — set to `false` to start disabled

## Notes

This extension is intentionally quiet on failure: if crunched rendering cannot be computed, the original assistant response still passes through.
