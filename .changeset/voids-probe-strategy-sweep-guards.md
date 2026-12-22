---
"@ifc-lite/wasm": patch
---

Opening cuts: refuse triangles, bowties and non-finite corners as four-point rectangle profiles; defer the parametric rectangle cut on a non-finite or misplaced box instead of cutting a full-wall slot; keep interior faces whose parity ray grazes a host corner and bound the shard sweep's component check; keep sub-micrometre pockets from being translated off their floor; read the flush band at every corner of a turned cutter frame; check depth-edge vertex indices for 32-bit overflow.
