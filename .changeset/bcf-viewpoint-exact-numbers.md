---
"@ifc-lite/bcf": patch
---

A BCF viewpoint number that is not exactly a decimal (`1,5`, `12abc`, `0x10`)
is now treated as unusable, so the camera is dropped as for any other broken
coordinate, instead of being read as its leading digits and placed elsewhere.
