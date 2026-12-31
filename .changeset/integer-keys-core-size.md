---
"@ifc-lite/wasm": patch
---

The engine module is smaller. Several lists are now sorted by integer keys, so fewer copies of the sort are compiled in. The output is unchanged.
