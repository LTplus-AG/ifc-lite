---
"@ifc-lite/cli": patch
"@ifc-lite/export": minor
"@ifc-lite/parser": minor
---

`ifc-lite export` without a filter to GLB, glTF, OBJ, OpenUSD, CityJSON, CityJSONSeq, GeoParquet, Rhino 3DM, HBJSON, DFJSON, IFCX, STEP or JSON-LD is up to twice as fast and uses about half the memory. It no longer reads a sound model into the TypeScript tables before it gives the file to the exporter. Output, messages and exit codes stay the same. A model the parser has something to say about is still parsed first.

- `@ifc-lite/parser` adds the small entry point `@ifc-lite/parser/step-input` with `validateStepInput`, `assertParsedEntities` and `plainStepModelBytes`, which returns the bytes of a model that needs no parse to be checked.
- `@ifc-lite/export` adds the small entry point `@ifc-lite/export/artifact-content` with the functions that count what an exported file holds.
