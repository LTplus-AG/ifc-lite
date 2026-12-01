---
"@ifc-lite/wasm": patch
---

README: the `encodeCompact` example now passes record format `2`. Without it the call encodes
nothing, so the example returned an empty batch.
