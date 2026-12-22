---
"@ifc-lite/wasm": patch
---

Slabs with many void formers cast into them load quickly and keep every void. Openings that lie wholly inside a slab are now taken out before the boolean cuts and added to the result as closed cavities, at any rotation of the building in plan (#14136).

A vertical opening with more than 1 mm of cover on every side is now always a cavity. Before, that depended on the slab. A rectangular extrusion with few openings, or any slab turned in plan, kept the cavity. In other axis-aligned slabs an opening at least as wide as the slab is thick was cut right through.
