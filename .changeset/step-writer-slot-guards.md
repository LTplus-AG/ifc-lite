---
"@ifc-lite/export": patch
---

Guard STEP attribute serialization against unsupported objects (including inside typed segment index arrays; direct `serializeStepValue` calls without a rejection callback now throw `Unsupported STEP attribute value` instead of stringifying objects), unquoted text lists, scalar bare `STRING` (`IfcTable.Name` in IFC2X3), wrong reference-list nesting depth (including 2D B-spline `ControlPointsList`), invalid named scalar/aggregate reference and text-list edits, and `[type, value]` SELECT tuples, retaining old values with warnings on refusal.
