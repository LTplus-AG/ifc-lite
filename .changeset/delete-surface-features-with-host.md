---
"@ifc-lite/wasm": patch
---

Rust only, in `ifc-lite-export`. An export plan that deletes an element now also removes the surface features attached to it through `IfcRelAdheresToElement`, as it does for openings and projections. They used to stay in the file without a host, which IFC4X3 does not allow. A feature stays while another remaining element has it, or when an Add in the plan names it (#14626).
