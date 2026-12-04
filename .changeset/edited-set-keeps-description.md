---
"@ifc-lite/export": patch
---

Editing a value in a property or quantity set no longer blanks what the set says about itself. The rewritten `IfcPropertySet` keeps its `Description`, and the rewritten `IfcElementQuantity` keeps its `Description` and `MethodOfMeasurement` (`'BaseQuantities'` in the common authoring-tool exports), copied from the source set as written. A set created in the session still has none, and two same-named source sets on one element that disagree leave the rewritten set without either.
