---
"@ifc-lite/cli": patch
---

`ifc-lite lod --level 0 --json` without `--out` now prints one JSON document on
stdout, the LOD0 geometry. It used to print that document followed by a second
summary document, which no JSON parser accepts.
