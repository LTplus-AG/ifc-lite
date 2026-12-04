---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

An edited quantity set keeps the GlobalIds of the `IfcElementQuantity` and `IfcRelDefinesByProperties` it replaces, as an edited property set already does (#12656). A set still written for another element keeps its own, and a merge bake still writes fresh ones. The TypeScript exporter and the Rust step-log writer do the same.
