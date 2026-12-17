# subagent adopt

`subagent adopt <id> [--parent <owner>] [--name <name>] [--label key=value]... [--agent] [--json]`

Explicitly opt an existing terminal into subagent accounting. As with launch,
omitted `--parent` means independent peer; explicit `--parent` resolves an owner
terminal and records an owned child. Optional name and labels provide the same
bookkeeping as launch. Marker and relationship metadata are reserved.

Adoption idempotently sets `labels.subagent='true'` and accounting relationship
labels. Peer adoption clears stale accounting parent labels. These labels govern
subagent listing and reported ownership, without changing the core terminal's
parent, running process, attachment or App presentation. Adoption never launches.

Visual nesting is also part of the contract: children appear beneath their
accounting parent, while peers lose former nesting. A compatible App ownership
adapter is required; labels alone do not establish visual success. See
[`visual-ownership.md`](../visual-ownership.md) for installation and verification.

Only adoption may target an unmarked terminal. Manual Pi and older launches stay
excluded from other subagent commands until adopted.

Pi equivalent: `subagent_adopt({id: '<id>', parent: '<owner>'})`; omit `parent` for a peer.
