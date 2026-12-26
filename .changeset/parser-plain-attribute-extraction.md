---
"@ifc-lite/parser": patch
---

Reduce temporary allocations when reading GlobalId and Name from contiguous STEP records by extracting plain ASCII strings in a single pass.
