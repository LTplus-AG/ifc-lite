---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

The engine module is smaller. Several lists are now sorted by integer keys, so fewer copies of the sort are compiled in. The output is unchanged.
