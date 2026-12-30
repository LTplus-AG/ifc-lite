---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

Mirrored copies of a repeated type now face outward in the streamed tiles of very large models and in the engine's native instanced result. They shared one template with the ordinary copies, so their triangles faced against their normals once the placement was applied. Mirrored and ordinary copies now get a template each there.
