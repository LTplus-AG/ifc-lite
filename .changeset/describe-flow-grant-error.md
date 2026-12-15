---
"@ifc-lite/mcp": patch
---

`describe_flow` no longer fails with INTERNAL_ERROR when the host's Flow grant for the graph is malformed or not exact. It returns `ok: false` with a `grantError` message instead.
