---
"@ifc-lite/export": patch
---

Preserve IFC2X3 image texture URLs during appearance cleanup by reading the URL from the source schema. The cleanup regression in `authored-resource-cleanup.test.ts` covers IFC2X3, IFC4 and IFC4X3 (#13807).
