---
"@ifc-lite/wasm": patch
---

A product that produces no mesh now reports an `IfcBooleanResult` that failed; before, it could report none (#14193). Such a boolean that comes out empty without using the CSG budget, such as one with an unsupported first operand, is counted once per representation item, also when several products share the item. Before, a discarded meshing attempt could use up the item's only report, so the total was 0 or 1 depending on element order and thread timing (#14192). This removes the known limit stated in the note for #14149. In the browser each geometry worker still counts separately.
