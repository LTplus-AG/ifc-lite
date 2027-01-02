---
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
---

Headless `bim.store.removeEntity` (`openModel`, `HeadlessBackend`, CLI scripts, and MCP `script_run_mutate`) now logs one `console.warn` when deleting a product other than a spatial element (an assembly, or an alignment with its segments) leaves `IfcRelAggregates` or `IfcRelNests` parts in the model without a living parent, naming the deleted element, how many parts stay behind (up to 10 ids), and how to collect them with `bim.decomposes(ref)` before deleting the parent and remove each with `bim.store.removeEntity(part.ref)`. Only deletions, reparenting, or undo performed before the next timer turn or session close suppress the warning; the browser viewer, MCP `entity_delete`, and direct `StoreEditor` / `@ifc-lite/create` calls do not emit it. `@ifc-lite/parser`'s effective relationship overlay now also resolves bracketed STEP reference lists in named list attribute edits, matching the STEP exporter.
