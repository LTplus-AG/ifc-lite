---
"@ifc-lite/data": minor
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
---

Distinguish known zero-attribute IFC entity classes (such as `IfcVertex`) from unknown classes and EXPRESS non-entity types on retype across attribute matching (`@ifc-lite/mutations`) and effective entity record resolution (`@ifc-lite/parser`), backed by shared schema attribute-name and non-entity lookups in `@ifc-lite/data` (`getNonEntityTypeNamesUpper`, `schemaEntityAttributeNames`, `resolveSchemaEntityAttributeNames`).
