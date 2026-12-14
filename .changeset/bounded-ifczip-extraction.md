---
"@ifc-lite/parser": patch
---

Bound IFCZIP archive metadata before JSZip materialization and inflate each entry into one validated output allocation. The default 4 GiB model ceiling is unchanged; entries of 2 GiB or more, which JSZip cannot extract, now fail with a clear size refusal, and archives that need ZIP64 end-of-directory fields are refused.
