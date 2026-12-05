# tldr

A Pi extension that summarizes long assistant replies into a compact follow-up message.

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
Set the TL;DR word limit.

- `off`, `disable`, or `disabled` turns summarizing off
- a non-negative number sets the limit

### `/tldr-status`
Show the current TL;DR settings.

## Behavior

- The extension watches assistant messages.
- If a reply is longer than the configured limit, it asks the model to produce a concise summary.
- The summary is sent back as a custom `tldr` message so it stays visually distinct.
- On session start, any persisted TL;DR config is restored.
- Messages of type `tldr` are removed from the model context so summaries do not recurse.

## Configuration

Environment variables:

- `TLDR_LIMIT` — default word limit, `100` if unset
- `TLDR_ENABLED` — set to `false` to start disabled

## Notes

The extension is intentionally quiet on failure: if summarization fails, the original assistant response still passes through.
