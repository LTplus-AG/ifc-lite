---
"@ifc-lite/sdk": patch
---

Honor `{ includeMutations: false }` in headless `bim.export.ifc()` so pending properties, quantities, attributes, entity creations/deletions/retypes, styles, and georeferencing edits are excluded from the exported STEP without modifying or losing pending session state.
