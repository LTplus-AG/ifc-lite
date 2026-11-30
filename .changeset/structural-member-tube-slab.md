---
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": minor
---

Structural analysis members mesh from their own attributes. An
`IfcStructuralCurveMember` is a 10 cm square tube along its edge (0.1 m at any
length unit, was 0.2 file units wide and flat), its sides facing the member's
local y and z with z from `Axis`. IFC2X3 members, which have no `Axis`, take
their placement's Z (its X when vertical). An `IfcStructuralSurfaceMember` with a
`Thickness` is a closed slab of that thickness centred on its face; without one
it stays the bare face. Direct callers of the Rust `IfcEdgeProcessor` now get
the capped tube instead of the flat ribbon.
