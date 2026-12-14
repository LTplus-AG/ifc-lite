---
"@ifc-lite/parser": patch
---

Bound IFCZIP archive metadata before JSZip materialization and inflate each entry into one validated output allocation. The default 4 GiB model ceiling is unchanged; entries of 2 GiB or more, which JSZip cannot extract, now fail with a clear size refusal, as do ZIP64 sizes or offsets of 4 GiB or more.
