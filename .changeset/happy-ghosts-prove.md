---
"@ifc-lite/create": minor
"@ifc-lite/export": minor
"@ifc-lite/mutations": patch
"@ifc-lite/parser": minor
---

Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `#9`. The edit survives STEP export and preserves other materials that share the original style. In `@ifc-lite/mutations`, `createEntity` (`StoreEditor.addEntity`) and `setPositionalAttribute` snapshot nested arrays and plain-object markers on write so later caller edits to retained arrays or markers cannot alias stored overlay records or bypass the attribute exposure barrier. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.

`EffectiveSourceRecord` adds an optional `unreadable?: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.
