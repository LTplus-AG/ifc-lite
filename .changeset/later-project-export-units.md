---
"@ifc-lite/export": patch
---

`Quantities.parquet` and IFCX files now give the right sizes for a later project that declares no length unit. Its numbers are in the first project's units, as the 3D view draws them, and so are the other kinds of unit that it leaves out. Before, they were taken as metres, so a file in millimetres came out 1000 times too large. If the first project was deleted in the session, such values have no known unit.
