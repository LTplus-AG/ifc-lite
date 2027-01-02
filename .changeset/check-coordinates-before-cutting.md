---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Planar cuts check their coordinates in one place before cutting. Invalid coordinates are refused instead of being processed. Shapes of valid input do not change.
