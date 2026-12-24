---
"@ifc-lite/data": minor
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
---

Distinguish known zero-attribute IFC entity classes (such as `IfcVertex`) from unknown classes on retype across attribute matching (`@ifc-lite/mutations`) and effective entity record resolution (`@ifc-lite/parser`), backed by shared schema attribute-name lookups in `@ifc-lite/data` (`schemaEntityAttributeNames`, `resolveSchemaEntityAttributeNames`).
