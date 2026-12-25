---
"@ifc-lite/mcp": patch
---

`model_convert` also returns the warnings of the export into the target schema, such as a value that the target requires and the model does not have. Only those of the pending edits were returned (#15092).
