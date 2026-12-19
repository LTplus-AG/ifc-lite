---
"@ifc-lite/wasm": patch
---

Geometry correctness guards: a georeferenced `IfcAlignment` ribbon keeps its width at national-grid coordinates (meshed in f64 about an anchor or the RTC before f32 narrowing) and a non-finite sample or rebased vertex refuses the alignment; an `IfcLine` with overflowing direction ratios keeps its direction; a Cartesian-trimmed `IfcEllipse` profile draws only its trimmed arc; a surface-of-revolution face whose boundary touches the axis keeps its angular span; a cylindrical face with a zero, negative or missing radius, or a missing or unresolved position, is refused and counted; and the half-space section cap no longer collapses on spans whose f32 diagonal overflows, skips meshes with non-finite vertices, decides a weld cell's on-plane verdict independently of vertex order, bounds its earcut fallback, leaves nearby uncut boundaries open, refuses rings with zero projected area or no triangles, and keeps a normal-less mesh normal-less.
