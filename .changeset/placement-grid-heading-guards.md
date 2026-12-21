---
"@ifc-lite/wasm": patch
---

Geometry: harden placement and fingerprint arithmetic against malformed and extreme input. A `PlacementRelTo` naming an `IfcGridAxis` is now refused whether or not the placement memo is warm, an `IntersectingAxes` entry that is not an `IfcGridAxis` can no longer read or overwrite another placement's memoised world, and a wrong-type `IfcGridPlacement.PlacementLocation` is refused as unsupported rather than missing. Grid axes and placement directions with huge finite ratios keep their offsets and orientation instead of collapsing to zero or NaN, the site heading is `None` for a non-finite axis and scale-invariant otherwise, parametric profile centring no longer overflows at extreme coordinates, the geometry fingerprint no longer overflows `i128` on extreme triangles, and `GeometryHasher::volume` returns `None` instead of `NaN` for non-finite positions (#14048).
