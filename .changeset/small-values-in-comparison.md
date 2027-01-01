---
"@ifc-lite/parser": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

The model comparison no longer reads small values as 0. An expansion coefficient of 1.2e-5 and one of 2.4e-5 counted as the same, and so did two very small areas. Small values below 0.1 (in SI units) are now compared with 4 significant digits, so more small differences can appear. A length, area, volume or angle below 1e-9 still counts as 0, because such a value comes out of computing; any other value does below 1e-15. From 0.1 upwards values are compared with 4 decimals as before.

`roundToScale` takes the unit type as an optional second argument. Fingerprints that were stored outside ifc-lite have to be built again before they are compared with new ones.
