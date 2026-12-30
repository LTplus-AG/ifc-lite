---
"@ifc-lite/mcp": minor
---

Use `draft_apply_param_ops` to place, move, resize or delete parametric objects in a session draft. The tool applies the entire batch with evaluated geometry or leaves the draft unchanged.

Draft scope checks include edits stored alongside a deletion.

MCP drafts retain schema declarations and imports when reopened. Resetting an input set by the base writes its fallback into the layer or refuses the batch if there is no fallback.
