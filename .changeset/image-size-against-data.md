---
"@ifc-lite/wasm": patch
---

An image inside an IFC file is now checked against its real data before memory is reserved for it. If the two do not fit together, or there is not enough memory, the element is drawn without its texture.
