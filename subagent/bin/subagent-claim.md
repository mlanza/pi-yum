# subagent claim

`subagent claim <id> [--agent] [--json]`

Explicitly opt an existing terminal into subagent management by setting
`labels.subagent='true'`. Resolves an address or terminal name, including an
unmarked terminal. Repeating the claim is harmless.

Only this command may target an unmarked terminal. Claim changes no other labels,
parent relationship, process, attachment or App presentation; it does not launch
an agent. Manual Pi and older subagent launches remain excluded from other
subagent commands until claimed.

Pi tool equivalent: `subagent_claim({id: '<id>'})`.
