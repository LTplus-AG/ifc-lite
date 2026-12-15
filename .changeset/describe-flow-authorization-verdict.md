---
"@ifc-lite/mcp": patch
---

`describe_flow` now reports the authorization verdict `run_flow` applies. A graph with a malformed capability, or an external request the host did not grant, now comes back as `ok: false` with `grantError` saying why; before, `describe_flow` returned `ok: true` for both while `run_flow` refused them. The text summary keeps the wiring and availability counts when `grantError` is set.

`run_flow`'s grant refusals no longer put the authorization digest in the error message. It is still in `details.authorization_digest`.
