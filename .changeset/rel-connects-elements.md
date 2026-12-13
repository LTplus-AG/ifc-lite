---
"@ifc-lite/create": minor
"@ifc-lite/export": minor
"@ifc-lite/mutations": minor
"@ifc-lite/parser": patch
---

Add `addRelConnectsElementsToStore`, which writes an `IfcRelConnectsElements` between two existing elements and refuses when the pair is already connected in either direction (including by `IfcRelConnectsPathElements` or `IfcRelConnectsWithRealizingElements`). `@ifc-lite/export` exposes `serializeStepValue`, `StoreEditor.isForStore` checks that a store belongs to an editor, and overlay snapshots now restore literal STEP strings in entity attributes.

The parser accepts STEP comments on either side of `=` in entity records so existing connections are detected even with commented headers.
