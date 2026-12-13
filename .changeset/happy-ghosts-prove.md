---
"@ifc-lite/create": minor
"@ifc-lite/export": minor
"@ifc-lite/mutations": patch
"@ifc-lite/parser": minor
---

Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `#9`. The edit survives STEP export and preserves other materials that share the original style. Overlay snapshots restore literal STEP strings in entity attributes. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.

`EffectiveSourceRecord` adds a required `unreadable: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.
