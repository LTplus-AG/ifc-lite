---
"@ifc-lite/data": patch
"@ifc-lite/parser": patch
"@ifc-lite/ifcx": minor
"@ifc-lite/export": patch
"@ifc-lite/rules": patch
---

`IfcxWriter`, `Ifc5Exporter`, Parquet `Entities` and filters now write and read the same GlobalId, Name, Description and ObjectType as the saved STEP file for both file elements and newly created ones, after edits by name or by position, using attribute positions from the model's schema.

- `ColumnarParser` now populates `EntityTable.description` and `EntityTable.objectType` for ordinary elements, so descriptions and object types from the file are exported without an edit.
- `stepAttributeText` keeps apostrophes in plain text (such as `'A'`) instead of stripping them as STEP quotes, and treats bare `*` as derived rather than text.
- `IfcxExportData` adds optional `schemaVersion` so `IfcxWriter` resolves attribute positions in the model's schema (such as IFC2X3 `IfcApproval`).
