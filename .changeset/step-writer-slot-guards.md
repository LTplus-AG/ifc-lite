---
"@ifc-lite/export": patch
---

Guard STEP attribute serialization against unsupported objects, unquoted text lists (including IFC2X3 `IfcTable.Name`), wrong reference-list nesting depth (including 2D B-spline `ControlPointsList`), and invalid scalar named references, retaining old values with warnings on refusal.
