---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Skip redundant opening merges and batches when a slab has exhausted its geometry budget. Remaining openings still follow the usual fallback and report failed cuts.
