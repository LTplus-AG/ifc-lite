---
"@ifc-lite/data": patch
---

`searchEpsgIndex` returns nothing when no entry matches. Before, every current entry counted as a match, so an unknown word such as a city name listed unrelated coordinate systems. A query such as `EPSG:2056` now finds the code.
