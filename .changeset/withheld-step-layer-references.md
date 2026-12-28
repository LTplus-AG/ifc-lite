---
"@ifc-lite/wasm": patch
---

Rust STEP exports now remove references to records withheld after a deletion. Layers keep surviving items, and warnings identify records that lost a required reference.
