---
"@ifc-lite/wasm": minor
---

Add shared Rust/WASM CityJSON, CityGML 1/2, height-grid seam stitching, 3D building massing, bounded corridor planning, received-terrain subtraction, neighborhood solar/shadow occlusion, and IFCG geoid/control certification engines.

CityGML keeps source surface numbers stable when it rejects an earlier polygon or encounters a repeated XLink. Height grids now check temporary triangle storage against the byte limit before allocation. Overlap checks reject oversized spatial indexes and enforce a limit of 50 million candidate pairs per shape, including on 32-bit WebAssembly.

Building massing handles dense convex footprints without quadratic ear clipping and limits work on complex rings. It rejects walls that collapse to zero height and measures foundation depth below ground while preserving deeper basements. Rejected metadata properties no longer consume the value budget of later properties.
