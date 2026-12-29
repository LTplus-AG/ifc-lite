---
"@ifc-lite/export": patch
---

Preserve the measure type and unit of a length edited to a whole number in STEP and IFCX with `preserveStep`. When a property changes from length to mass, text or boolean, omit the old length unit reference. Text, booleans and logical values take over no unit from the file, also not from a property that was empty. A property that is cleared stays in its unit.

Blank text set by name in a required measure, such as `SegmentLength` of `IfcCurveSegment`, is refused with a warning instead of written as `$`. Blank text still clears an optional measure.
