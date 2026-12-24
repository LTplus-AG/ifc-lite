---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

The warning about an `IfcQuantityNumber` that an IFC2X3 or IFC4 export leaves out names the quantity, its value, its set and its element also when the file has a comment before them. Before, the name was empty.
