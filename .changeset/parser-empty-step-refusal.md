---
"@ifc-lite/parser": minor
"@ifc-lite/cli": patch
"@ifc-lite/sdk": patch
---

A STEP file whose DATA section has content but no record the parser can read is now refused instead of loading as an empty model. `parseModel` (and so the SDK's `openModel`) and `parseAuto`'s STEP branch throw `IfcInputError` with code `MISSING_DATA`, and the new `assertParsedEntities(store, bytes, label)` applies the same rule to a store from the tolerant `IfcParser.parseColumnar`. The CLI loader uses it, so every command that loads a model (`info`, `query`, `export`, …) now exits 1 with the reason on a file whose DATA section is only `#1=garbage;` or a stray line, instead of printing `Entities: 0`; `check` and `delivery` report it as an error entry. A store with no entity from a file that has no `END-ISO-10303-21;` terminator is refused as `TRUNCATED_STEP`, the code `parseModel` gives it, so `parseAuto` and `delivery` no longer accept a file cut off inside DATA as empty. An empty DATA section (only whitespace or comments, as a delta export with no changes writes) still loads as an empty model. `oci push`, which checks the envelope without parsing, and the MCP recovery loader are unchanged.
