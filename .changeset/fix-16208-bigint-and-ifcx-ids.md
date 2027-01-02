---
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
---

Fix integer equality beyond `Number.MAX_SAFE_INTEGER` in IDS validation and surface IFCX classifications and material names during IDS checks:

- `@ifc-lite/ids`: compare integer-typed values (`IFCINTEGER`, `xs:integer`, etc.) with exact `BigInt` integer equality across plain, integral decimal, scientific, and `> 2^53` forms (such as `9007199254740992` vs `9007199254740993`) while preserving floating-point tolerance for real datatypes (`IFCREAL`, `xs:double`, `xs:float`, `xs:decimal`).
- `@ifc-lite/ifcx` & `@ifc-lite/parser`: extract structured `ifclite::classifications` records with `AssociatesClassification` edges into tabular IFCX stores, and fall back to the entity table's `IfcMaterial` name/description when tabular `getEntity` records have no STEP attribute array so both required and prohibited IDS classification and material rules evaluate accurately.
