---
"@ifc-lite/wasm": patch
---

The model scan looks up a STEP type name as written before folding its case, so files that already write type names in uppercase skip that pass. Results are unchanged.
