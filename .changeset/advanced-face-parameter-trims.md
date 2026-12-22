---
"@ifc-lite/wasm": patch
---

A circle, ellipse, line or B-spline that an advanced face trims by parameters is drawn between those parameters. It was drawn untrimmed: a full circle for an arc, the length of its vector for a line. Angles follow the file's plane angle unit, and `MasterRepresentation` decides where a trim gives both a point and a parameter. A B-spline trimmed by points is followed between those points only. A trimmed line with `SenseAgreement` `.F.` now runs from `Trim1` to `Trim2` like an arc does, so a composite edge no longer doubles back over it.
