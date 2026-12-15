---
"@ifc-lite/wasm": patch
---

With global instancing enabled, the streaming pre-pass avoids allocating full entities just to read geometry references. It validates complete STEP records and uses the decoder cache for large shared records. The 200,000 occurrence limit is unchanged.
