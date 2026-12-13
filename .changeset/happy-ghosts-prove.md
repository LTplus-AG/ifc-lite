---
"@ifc-lite/create": minor
"@ifc-lite/export": minor
"@ifc-lite/mutations": patch
"@ifc-lite/parser": minor
---

Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. The edit survives STEP export and preserves other materials that share the original style. `@ifc-lite/export` exposes `serializeStepValue`, and overlay snapshots restore literal STEP strings in entity attributes. `@ifc-lite/parser` exposes `namedMetadataValue`, which the style reader now uses to decode named edits.
