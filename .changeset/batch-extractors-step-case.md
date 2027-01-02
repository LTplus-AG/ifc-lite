---
"@ifc-lite/parser": patch
---

`extractMaterials`, `extractClassifications`, and `extractGeoreferencing` previously returned empty results when called directly with the uppercase STEP entity maps produced by `IfcParser.parse()`. They now accept both uppercase STEP names and PascalCase EXPRESS names, returning the same extracted materials, classifications, and georeferencing data for both spellings.
