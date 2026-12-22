---
"@ifc-lite/wasm": patch
---

Geometry: fix void-cut and mapped-item edge cases. Mapped items whose `IfcDirection` ratios overflow the norm (beyond about `1E154`) no longer get a NaN or zero frame column; such a direction is now normalized as a direction, and an authored mirroring Axis2 is kept. The rectangular opening fallback no longer deletes triangles outside the opening or leaves flush walls uncut on origin-centred openings. The over-cut guard now applies to inward-wound hosts. Georeferenced thin hosts can take the 2D opening path in the local frame. Rejected speculative cuts no longer leave false boolean failures in host diagnostics.
