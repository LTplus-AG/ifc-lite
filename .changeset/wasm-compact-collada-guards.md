---
"@ifc-lite/wasm": major
---

Harden several Rust edge cases behind the WASM build. **Breaking for malformed input:** COLLADA/KMZ export (`exportKmzFromMeshes`) now throws `MALFORMED_MESH_INPUT` for meshes whose coordinates lie beyond the f32 range, where it previously returned a KMZ containing `inf` (it also no longer overflows when centring huge bounds). Compact geometry encoding now refuses meshes whose bounds exceed the integer lattice instead of overflowing. Panic-location scrubbing drops the username from case-insensitive Windows home paths such as `c:\users\…`, keying on the last home segment so an earlier home-like directory cannot shield it. HBJSON adjacency no longer pairs faces whose derived normal or area overflows (finite vertices far beyond any real model).
