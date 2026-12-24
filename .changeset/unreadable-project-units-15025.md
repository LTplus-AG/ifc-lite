---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

When an `IfcProject`, `IfcUnitAssignment`, or assigned unit record cannot be read (too wide or syntax error), the length unit now counts as unknown rather than silently falling back to metres: geometry is refused, storey elevations, material layer thicknesses, and scaled placements are omitted, and a warning names the unreadable record. Files that declare no length unit still read in metres.
