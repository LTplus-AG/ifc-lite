---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Follow bent grid axes and circular vertical curves as they are drawn.

- A product placed on an `IfcGridAxis` that bends now stands on the axis itself. It was placed on the straight line between the ends of the axis. Without a `PlacementRefDirection` it is turned along the first axis where that axis bends. If a bent axis crosses the other one more than once, which IFC does not allow, the placement is refused and counted. Straight axes are read as before.
- An IFC4X1 `IfcAlignment2DVerSegCircularArc` is evaluated on its circle instead of a parabola of the same radius. An arc longer than its circle reaches keeps the parabola, and the sampled alignment is reported as approximate.
