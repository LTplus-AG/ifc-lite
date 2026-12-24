---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

STEP export and subset export now write the records of the opened file in the order they have in that file (#14624).

Before, both wrote them by record number. If a file had its records in another order, saving it changed the order of an element's property sets, even without an edit. When an element has two sets with the same name, a later edit by name could then reach the other set.

`exportStep` with a mutation log, the writer for files too large for `StepExporter`, had the same fault and now keeps the file order too.

Property records that were indexed separately on large files are also written at their own place now, not after all other records.

If a file uses one record number twice, once for a property value and once for something else, `StepExporter` could write both. It now writes only the last of them and reports the other.

A conversion from IFC2X3 can need new record numbers for material and profile values. When the free numbers run out, the record that comes first in the file now keeps its value, and `analyzeConversionLoss` reports the ones that lose theirs.

On large files, where property values are indexed separately, `analyzeConversionLoss` missed the records an upgrade leaves out because a required reference is lost. It reports them there too now.
