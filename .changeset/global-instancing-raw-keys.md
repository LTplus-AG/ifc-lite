---
"@ifc-lite/wasm": patch
---

With global instancing enabled, the streaming pre-pass reads geometry references directly from STEP records and falls back to decoding when needed. The 200,000 occurrence limit is unchanged. A malformed field unrelated to those references can now leave a usable grouping key. Meshing and template checks still apply.
