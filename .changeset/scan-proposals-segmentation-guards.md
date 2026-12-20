---
"@ifc-lite/wasm": patch
---

Scan-to-BIM guards. `proposeScanElements` now refuses malformed segmentation reports (non-finite geometry, zero normals or axes, negative areas, radii or rms, arcs outside 0..=360 degrees) and `scanToModel` scales outside 1e-6..=1e6, instead of proposing elements with NaN or infinite values. Columns and walls no longer get negative heights when a floor and a ceiling closer than `levelSnapMetres` would snap their ends past each other. A floor or ceiling outline without area no longer captures snaps anywhere in the plan. A wall pair measures the same thickness whichever face comes first. Confidence is 0 rather than `null` for NaN fit statistics.

`segmentScanPoints` refuses a large `normalNeighborRings` with its range error in debug builds too (the count overflowed and panicked there; release and wasm builds already returned the error), falls back to RANSAC when a ring's seed cylinder does not refit or refits to too small a share, scores voxels without normals by distance in RANSAC, reports a surface once when two fits describe it high above height 0 or with a non-zero `origin`, pools the strip-cut pieces of a wide column high above height 0, never reports a faceted column with fewer than six sides, rejects singular bend estimates instead of accepting them as flat, and keeps its point counts consistent after a voxel-budget error.
