---
"@ifc-lite/cli": patch
"@ifc-lite/export": minor
"@ifc-lite/parser": minor
---

Unfiltered CLI exports to GLB, glTF, OBJ, OpenUSD, CityJSON, CityJSONSeq, GeoParquet, Rhino 3DM, HBJSON, DFJSON, IFCX, STEP, and JSON-LD no longer parse the model in TypeScript, query every element, or load the unused core WebAssembly module before discarding the results.

- `@ifc-lite/cli` validates STEP/IFCZIP input directly and dispatches unfiltered geometry and whole-model exports straight to the Rust exporters, skipping the unused TypeScript parse, entity query, core WebAssembly initialization, and duplicate OBJ vertex counting while keeping the same output bytes, exit codes, and error messages. Filtered exports and tabular/IFC exports keep the parsed path unchanged.
- `@ifc-lite/parser` adds a lightweight `@ifc-lite/parser/step-input` entry point for STEP/IFCZIP envelope and readable-record validation and speeds up envelope scanning over large DATA sections.
- `@ifc-lite/export` adds a lightweight `@ifc-lite/export/artifact-content` entry point and scans OBJ, OpenUSD, and STEP text artifacts directly from UTF-8 bytes without decoding the whole file into a string.
