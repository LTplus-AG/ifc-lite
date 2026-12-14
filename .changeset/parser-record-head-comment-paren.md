---
"@ifc-lite/parser": patch
---

Read relationships and attributes correctly when a comment in a record head holds a `(`, as in `#8 /* ( */ = IFCRELDEFINESBYPROPERTIES(...)`. The byte readers took the first `(` as the start of the argument list, so such a relationship got no edges (its property sets were missing) and GlobalId, Name and Representation reads landed on the wrong attribute.
