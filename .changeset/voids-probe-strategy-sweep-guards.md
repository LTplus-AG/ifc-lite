---
"@ifc-lite/wasm": patch
---

Opening cuts: refuse triangles, bowties and non-finite corners as four-point rectangle profiles; defer the parametric rectangle cut on a non-finite or misplaced box instead of cutting a full-wall slot; read the wall-frame alignment tolerance from world bounds so a host stored about its own origin (the wasm default) cuts like a world-stored one; keep interior faces whose parity ray grazes a host corner and bound the shard sweep's component check; keep sub-micrometre pockets from being translated off their floor; read the flush band at every corner of a turned cutter frame; remove a glued cutter membrane only where an opposite cap in the same plane covers it, as a whole region of equal area on both sides (differently triangulated and one-triangle caps included; a single sheared solid, offset or stepped caps are kept), and ignore NaN or out-of-range triangles there; check depth-edge vertex indices for 32-bit overflow.
