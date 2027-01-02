---
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
---

Fix integer equality/bounds beyond `Number.MAX_SAFE_INTEGER`, non-finite float overflow guards, and IFCX classifications/material discovery during IDS checks:

- `@ifc-lite/ids`: compare integer-typed values (`IFCINTEGER`, `xs:integer`, etc.) with exact canonical integer equality and ordering across plain, integral decimal, scientific, and `> 2^53` forms (such as `9007199254740992` vs `9007199254740993`, rejecting non-integral values like `1.5` in both equality and integer bounds) while preserving floating-point tolerance for real datatypes (`IFCREAL`, `xs:double`, `xs:float`, `xs:decimal`) and rejecting non-finite overflow literals (such as `1e9999999`).
- `@ifc-lite/ifcx` & `@ifc-lite/parser`: extract structured `ifclite::classifications` records with `AssociatesClassification` edges into tabular IFCX stores via internal non-enumerable symbol carriers (no public API additions), and fall back to the entity table's `IfcMaterial` name/description when tabular `getEntity` records have no STEP attribute array so both required and prohibited IDS classification and material rules evaluate accurately.
