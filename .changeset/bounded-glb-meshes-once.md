---
"@ifc-lite/wasm": patch
---

GLB export of an IFC file of 64 MB or more is faster: the geometry is computed once instead of twice when it fits in 512 MB of extra memory. Larger models are exported as before. The exported file is unchanged, byte for byte.
