---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Converting IFC4 or IFC4X3 to IFC2X3 no longer drops property sets and quantity sets that share one `IfcRelDefinesByProperties`. `MergedExporter` and the Rust plain and merged writers wrote `$` in place of the list, so the elements lost all of those sets. Now the relation keeps the first set, and every other set gets a relation of its own right after it.
