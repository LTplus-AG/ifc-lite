---
"@ifc-lite/export": patch
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
---

Preserve explicitly reattached IFC property sets through later edits and renames. STEP export keeps their member edits with the original record, retains separately authored replacements, and uses file order to resolve edits to same-named sets.
