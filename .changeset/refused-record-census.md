---
"@ifc-lite/parser": patch
"@ifc-lite/viewer": patch
---

The drop census, which counts the records a load kept and skipped, is no longer lost on the way. A model parsed in a worker now carries the same census as a direct parse, and so does a model reopened from the browser database cache. Models cached before this change stay cached and have no census, which means "unknown", not "nothing skipped".

The census no longer counts a relationship class as indexed when all its records were refused as too wide to build. It lists such a class with the classes that give no edges.

A record that is too wide to build and that only the georeferencing step reads is now reported while the file loads, in the `refused: …` line of `onDiagnostic`. Before, it could be found only after that line, and the viewer could then cache the load. In a direct parse this covers `IfcRigidOperation`, `IfcMapConversionScaled`, `IfcGeographicCRS`, `IfcWellKnownText`, `IfcConversionBasedUnitWithOffset`, `IfcContextDependentUnit` and `IfcMonetaryUnit`. The parser worker reports a record of any type that this step refuses. If it finds one after the first line, a second line gives the number of further records.
