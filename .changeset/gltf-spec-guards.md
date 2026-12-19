---
"@ifc-lite/wasm": patch
---

GLB export stays glTF-valid at its edges: quantized meshes of exactly 65,536 vertices use 32-bit indices instead of writing the banned 65535 index, material alpha is clamped to 0..1, an oversized GLB returns `TOO_LARGE` instead of panicking, and loaded meshes whose origins place a vertex beyond 32-bit float range are refused as malformed input.
