---
"@ifc-lite/export": minor
"@ifc-lite/viewer": patch
---

An IFCX export of an IFCX file with ifcx-param data keeps that data (`ifcxparam::*`) for the elements you did not change: their inputs, stamps, types, stored shapes and definitions. The exported file can be read again as parametric.

An element you edited or moved, or whose stored shape does not fit its inputs, is written without this data, because its stamps would no longer be true. `stats.parametricDataLeftOut` of `Ifc5Exporter` names each such element, and the export dialog says so, as before.
