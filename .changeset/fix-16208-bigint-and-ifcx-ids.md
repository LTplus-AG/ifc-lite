---
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
---

Fix integer equality beyond `Number.MAX_SAFE_INTEGER` in IDS validation and surface IFCX classifications and material names during IDS checks:

- `@ifc-lite/ids`: compare integer literals with exact `BigInt` equality so values beyond `2^53` (such as `9007199254740992` vs `9007199254740993`) never collide through IEEE-754 rounding.
- `@ifc-lite/ifcx` & `@ifc-lite/parser`: extract structured `ifclite::classifications` records with `AssociatesClassification` edges into tabular IFCX stores, and fall back to the entity table's `IfcMaterial` name/description when tabular `getEntity` records have no STEP attribute array so both required and prohibited IDS classification and material rules evaluate accurately.
