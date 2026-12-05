---
"@ifc-lite/renderer": patch
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

Bolt holes and other millimetre detail no longer draw jagged (#12879). The renderer stores vertices on a lattice of about 1 mm, and a snapped vertex moves up to 0.85 mm. An Ø18 mm hole in 36 segments has 1.6 mm edges, so its outline came out as an irregular polygon. The lattice guard measured loss as a share of an element's area: collapsed faces (#9068) and faces turned past 20° (#11444). A hole is a sliver of its plate's area, and snapping moves its outline mostly within the plate's plane, so neither share caught it.

The guard now also counts edges. An edge is distorted when snapping moves one of its ends, relative to the other, by more than a quarter of the edge's length. An element with more than 8% of its triangle edges distorted stays on exact f32 vertices, in a bucket of its own; the rest of its colour still quantizes.

- `@ifc-lite/renderer`: scene routing and the batch gate apply the rule. Scene snapshots move to revision 5, so a reopen does not adopt batches built under the old guard.
- `@ifc-lite/wasm`: the compact encoder refuses such a mesh, counted under `Collapse`, so it reaches the renderer as an f32 mesh.
- `@ifc-lite/viewer`: compact cache entries are keyed `-cg2`. An entry written before this release still holds jagged rows, so the next open parses again. Exact f32 entries are kept.

Elements with the most fine detail now take more memory: 16 more bytes per vertex. Across 14 test models, this moves up to 11% of a model's vertices to f32, and 36% in one model with many doors. Those elements are door handles, bolts, furniture and small steel sections, whose detail the lattice distorted in the same way.
