---
"@ifc-lite/create": minor
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/cli": minor
---

Add `bim.store.removeWithParts(ref, options?)` to remove an element together with its decomposed parts (`IfcRelAggregates` and `IfcRelNests`) at every level in one undo step, with optional `{ preview: true }` dry-run inspection. Parts also belonging to another living whole stay (along with what they hold) and are returned in `kept`; cycles and spatial elements are refused without changing the model.
