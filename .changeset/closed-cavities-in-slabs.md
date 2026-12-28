---
"@ifc-lite/wasm": patch
---

Hollow spaces inside a floor stay closed. An opening made of solids that lie wholly inside a slab, such as void formers, was cut through both faces of the slab when two of the solids touched or overlapped, and also for a single one in a slab that is not a plain box. The volume was then too small and nothing was reported. An opening with cover above and below, also a single one as large as a rooflight, now stays closed as it is modelled. This holds for whatever lies flat, with a fall of less than 3 degrees. An opening that ends at most 1 mm short of both faces is still a hole, and windows and doors in walls are cut as before.
