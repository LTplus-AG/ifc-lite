---
"@ifc-lite/renderer": patch
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

Bolt holes and other millimetre detail no longer draw jagged (#12879). The renderer stores vertices on a lattice of about 1 mm, and a snapped vertex moves up to 0.85 mm. An Ø18 mm hole in 36 segments has 1.6 mm edges, so its outline came out as an irregular polygon; a 1 mm pier between two openings on a rotated plate stretches by 38–95%. The lattice guard measured loss as a share of an element's area: collapsed faces (#9068) and faces turned past 20° (#11444). A hole or 1 mm clearance is a sliver of its plate's area, and snapping moves its outline mostly within the plate's plane, so neither share caught it.

The guard now also counts triangles whose edges the lattice distorts. A triangle is distorted when snapping moves one end of any of its edges, relative to the other, by more than 25% of its length, and severely distorted past 35%. An element with more than 23% of its triangles distorted (or more than 15% severely distorted) stays on exact f32 vertices, in a bucket of its own; the rest of its colour still quantizes.

- `@ifc-lite/renderer`: scene routing and the batch gate apply the rule. Scene snapshots move to revision 5, so a reopen does not adopt batches built under the old guard.
- `@ifc-lite/wasm`: the compact encoder refuses such a mesh, counted under `Collapse`, so it reaches the renderer as an f32 mesh.
- `@ifc-lite/viewer`: compact cache entries are keyed `-cg2`. An entry written before this release still holds jagged rows, so the next open misses that compact entry and parses again unless a usable exact f32 entry is already cached (exact f32 entries are kept).

Elements with fine millimetre detail now take 16 more bytes per vertex. Counting triangles rather than edges keeps full weight on bolt holes and 1 mm clearances (one short rim/gap edge per triangle) without triple-counting uniformly fine hardware: across typical corpus models this moves 2.7–14.6% of vertices to f32 (4.8% on FZK-Haus, 6.0% on dental_clinic, 10.9% on skolebygg, 14.6% on Snowdon-Str), and up to 34.4% on the door-heavy ISSUE_098.
