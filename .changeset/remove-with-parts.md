---
"@ifc-lite/create": minor
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/cli": minor
---

Add `bim.store.removeWithParts(ref, options?)` to remove an element together with its decomposed parts (`IfcRelAggregates` and `IfcRelNests`) at every level atomically (recorded as a single undo/redo step in the viewer), with optional `{ preview: true }` dry-run inspection. Parts also belonging to another living whole or host stay (along with what they hold) and are returned in `kept`; cycles, hostless kept features, spatial elements, and IFCX/tabular models without a STEP entity index are refused without changing the model. `@ifc-lite/create` exports `@internal` `removeProductWithPartsInStore` for shared use by the SDK and viewer; programs call `bim.store.removeWithParts`.
