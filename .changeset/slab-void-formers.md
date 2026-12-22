---
"@ifc-lite/wasm": patch
---

Slabs with many void formers cast into them load quickly and keep every void. Openings that lie wholly inside a slab are now taken out before the boolean cuts and added to the result as closed cavities, at any rotation of the building in plan (#14136).

A vertical opening that lies wholly inside an axis-aligned slab is now a cavity, as it already was in a slab turned in plan. It used to be cut through the slab.
