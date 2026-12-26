---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

Editing one quantity in the STEP export no longer changes the rest of the model's quantities (#15056).

- The other quantities of the set stay the records of the file, with their unit, Description and Formula. Complex quantities (`IfcPhysicalComplexQuantity`) were dropped from the set and now stay in it.
- When an element has two quantity sets with the same name, the edit changes one of them and the other stays as it is. Both used to get a new GlobalId and lose their Description and MethodOfMeasurement.

The Rust writer (`exportStep` with a mutation log) does the same, and there too a renamed and edited quantity set is saved once (#14842).
