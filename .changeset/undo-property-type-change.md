---
"@ifc-lite/mcp": minor
"@ifc-lite/sdk": minor
---

Preserve prior property values, value types, IFC datatypes, and unit references when undoing type-changing single-property updates in live MCP sessions.

MCP `entity_set_property`, `mutation_batch`, and `script_run_mutate` now record single-property updates through `recordCompoundMutation` (with an explicit `{ recordPropertyUndo: true }` opt-in on `createHeadlessMutateAdapter` so CLI, flow, and non-undoable bulk writes keep zero compound retention overhead). Live-session undo losslessly restores the prior overlay entry — removing it on return to an untouched base property so STEP export reuses the original source atom (including IFC unit references) verbatim. Breaking in `@ifc-lite/mcp` (`0.x` minor): unrecorded or serialized-overlay raw `UPDATE_PROPERTY` replay now fails closed with `INVALID_INPUT` on incompatible non-null value/type pairs instead of silently corrupting exports (absent `null` prior values remain revertible across all property types, and `Logical` preserves `IFCLOGICAL(.U.)`).
