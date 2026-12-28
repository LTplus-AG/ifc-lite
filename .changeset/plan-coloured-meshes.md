---
"@ifc-lite/wasm": minor
---

Export plans can write one body of several meshes, each in its own colour (Rust `ifc_lite_export::plan`).

`Representation::Meshes` takes a list of `StyledMesh`, a mesh and an optional `SurfaceColour`. An added object, or a type its occurrences share, can now keep a window's wooden frame and clear glass apart. Each mesh becomes its own item in a single `Body` representation, and each mesh with a colour gets its own `IfcStyledItem`. `Representation::Mesh` writes the same bytes as before. No JavaScript API changes.
