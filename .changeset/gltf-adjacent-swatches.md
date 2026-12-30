---
"@ifc-lite/wasm": patch
---

Preserve distinct shades and opacity in glTF and GLB exports, including repeated meshes. Colours less than one percentage point apart could share the first material encountered, even across the boundary between translucent and opaque.
