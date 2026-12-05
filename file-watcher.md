# file-watcher

A Pi extension that watches a directory and wakes the session when files change.

## Load path

This repo loads the extension from `.pi/settings.json`:

```json
{
  "extensions": [
    "../huh.js",
    "../file-watcher.js",
    "../tldr.js"
  ]
}
```

Restart Pi or reload the session after changing the settings.

## Tools

### `watch_files`
Start watching a directory.

Parameters:
- `dir` — directory to watch; may be relative (`.`, `..`, `src`)
- `ignore` — gitignore-style patterns supplied directly
- `ops` — which events wake the watch: `add`, `mod`, `del`
- `reaction_delay` — time in seconds before the watch starts reacting after the first matching file event; `0` means immediate
- `settle_delay` — maximum time in seconds to wait for quiet after reaction starts; quiet earlier fires sooner, otherwise the watch fires when the timer expires; `0` means immediate
- `reminder` — optional note included with the wake-up message
- `limit` — number of wake-ups; `null` means unlimited
- `expire` — optional expiration:
  - `null`
  - seconds from now
  - ISO date string

Returns a 5-character watch id. Keep it for `unwatch_files`.

### `unwatch_files`
Stop a watch by id.

### `checkout`
Add a file or directory to the global checkout ignore list.
Use it before writing while a watch is active so you do not wake yourself.

### `checkin`
Remove a path from the checkout ignore list.

### `watch_status`
Show active watches, queued events, and the current checkout list.
Expired watches are cleaned up first.

## Behavior

- `dir` is resolved relative to the current working directory.
- Ignore handling combines the direct `ignore` patterns and the current checkout list.
- Checkout is a dynamic ignore list, not a special event type.
- Watches are recursive and track new subdirectories as they appear.
- Expiry is lazy: expired watches are removed when something inspects or triggers the watch.
- `limit` decrements after each wake-up; when it reaches zero the watch stops.

## Example

```text
watch_files({
  dir: ".",
  ignore: ["dist/", "*.log"],
  ops: ["add", "mod", "del"],
  reaction_delay: 2,
  settle_delay: 5,
  limit: null,
  reminder: "Review generated files before continuing."
})
```

Before editing files, call `checkout(path)`; after editing, call `checkin(path)`.
