---
"@ifc-lite/wasm": patch
---

Harden several Rust edge cases behind the WASM build: compact geometry encoding now refuses meshes whose bounds exceed the integer lattice instead of overflowing, panic-location scrubbing drops the username from lowercase Windows `c:\users\…` paths, COLLADA/KMZ export refuses coordinates beyond the f32 range rather than writing `inf` (and no longer overflows when centring huge bounds), and HBJSON adjacency no longer pairs faces that contain non-finite vertices.
