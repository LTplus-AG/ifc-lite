---
"@ifc-lite/export": patch
---

Counts set directly on a record follow the IFC version of the exported file.

- An export from IFC4X3 to IFC4 or IFC2X3 keeps the fraction of `CountValue` and of a value typed as `IfcCountMeasure`. Before, `2.5` was written as `3`, and a value from 1e21 on stopped the export.
- An export from IFC4 or IFC2X3 to IFC4X3 rounds such a value and names it, as it does for a count in a rewritten quantity set. Before, the value was left out, and the quantity was not valid without it. A value from 1e21 on stops the export, because IFC4X3 has no number for it.
- An edit that was refused is also named when its property was renamed in the same session.
