---
"@ifc-lite/wasm": patch
---

`exportStep` with edits writes a count set directly on a record for the IFC version of the exported file, as `StepExporter` does.

An export from IFC4X3 to IFC4 or IFC2X3 keeps the fraction of `CountValue` and of a value typed as `IfcCountMeasure`. Before, `2.5` was written as `3`, and a value from 1e21 on stopped the export. An export to IFC4X3 rounds such a value and names it in the warnings. Before, it was left out, and the quantity was not valid without it.
