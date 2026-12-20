---
"@ifc-lite/mcp": patch
"@ifc-lite/sdk": patch
---

Preserve prior property values, value types, IFC datatypes, and unit references when undoing type-changing single-property updates in live MCP sessions.

MCP `entity_set_property`, `mutation_batch`, and `script_run_mutate` now record single-property updates through `recordCompoundMutation` (with an explicit `{ recordPropertyUndo: true }` opt-in on `createHeadlessMutateAdapter` so CLI, flow, and non-undoable bulk writes keep zero compound retention overhead). Live-session undo losslessly restores the prior overlay entry — removing it on return to an untouched base property so STEP export reuses the original source atom (including IFC unit references) verbatim. Unrecorded or serialized-overlay raw `UPDATE_PROPERTY` replay now fails closed on incompatible value/type pairs instead of silently corrupting exports.
