---
"@ifc-lite/georef-check": minor
"@ifc-lite/sdk": minor
"@ifc-lite/viewer": patch
---

The georeferencing check warns about an EPSG code that is not in the bundled copy of the EPSG register (`CRS_CODE_NOT_LISTED`) instead of saying "No problems found". `CrsCatalog` has an optional `isRegister` flag; without it, a missing code is not reported.
