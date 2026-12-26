---
"@ifc-lite/export": patch
"@ifc-lite/mutations": minor
"@ifc-lite/parser": patch
---

Keep deleted property and quantity sets hidden when renamed, and preserve explicitly reattached IFC property sets through later edits and renames. STEP export keeps their member edits with the original record, retains separately authored replacements, and uses file order to resolve edits to same-named sets.

`@ifc-lite/mutations` now exports `AttachmentOwnership` and the `AttachmentEdge` type for tracking property sets through edits. It also exports `quantityRecordDeletion` and `removedTypeQuantities` to identify deleted quantity sets and sets removed from a type's `HasPropertySets` list.
