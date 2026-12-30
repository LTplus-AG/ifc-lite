---
"@ifc-lite/wasm": minor
---

Export plans can write one body of several meshes, each in its own colour (Rust `ifc_lite_export::plan`).

`Representation::Meshes` takes a list of `StyledMesh`, a mesh and an optional `SurfaceColour`. An added object, or a type its occurrences share, can now keep a window's wooden frame and clear glass apart. Each mesh becomes its own item in a single `Body` representation, and each mesh with a colour gets its own `IfcStyledItem`. In IFC2X3 one open mesh makes every item of the body a surface model, and each shell still says whether it is closed. `Representation::Mesh` writes the same bytes as before. No JavaScript API changes.
