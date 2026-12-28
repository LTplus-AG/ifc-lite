---
"@ifc-lite/data": patch
"@ifc-lite/cache": patch
---

A number property without a value now reads as `null` instead of 0, so a filter for 0 no longer finds it. In a restored table that stores a name more than once, lookups, filters and sums by that name now find all of its properties and quantities.
