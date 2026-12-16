# pi-yum

Pi extension repo for local tooling and session helpers.

## Loaded extensions

This repo loads extensions through `.pi/settings.json`:

```json
{
  "extensions": [
    "../file-watcher.js",
    "../tldr.ts"
  ]
}
```

Current ported extensions:

- `file-watcher.js` — watch a directory and wake on file changes
- `tldr.ts` — summarize long assistant replies into a compact follow-up message
- `tell.js` — preload session statements with `/tell <text>` without waking the agent

## Docs

- [`baton.md`](./baton.md)
- [`tell.md`](./tell.md)
- [`file-watcher.md`](./file-watcher.md)
- [`tldr.md`](./tldr.md)
- [`pi-read-tracker.md`](./pi-read-tracker.md)
- [`pi-web-tracker.md`](./pi-web-tracker.md)

## Notes

- The ported extensions live at the repo root, not under `.pi/`.
- Reload Pi after changing `.pi/settings.json`.
- `tldr.ts` uses Pi's bundled `@earendil-works/pi-tui` at runtime.
