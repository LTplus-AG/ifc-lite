---
"@ifc-lite/parser": minor
"@ifc-lite/georef-check": patch
---

Export tree-shakeable `forEachTypeId` and `sampleTypeIds` helpers from `@ifc-lite/parser`, and use them with `CompactEntityIndex.getByteRange` when reading authored coordinates for georeference checks without materializing multi-million-entry buckets.
