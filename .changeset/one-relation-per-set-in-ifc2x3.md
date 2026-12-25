---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Converting IFC4 or IFC4X3 to IFC2X3 no longer drops property sets and quantity sets that share one `IfcRelDefinesByProperties`. `MergedExporter` and the Rust plain and merged writers wrote `$` in place of the list, so the elements lost all of those sets. Now they write what `StepExporter` writes: every relation names one set, and relations to the same set become one that lists every element carrying it. If two sets with the same name change places on an element, the export warns about it.
