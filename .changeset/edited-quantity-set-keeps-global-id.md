---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

An edited quantity set of an element keeps the GlobalIds of the `IfcElementQuantity` and `IfcRelDefinesByProperties` it replaces, as an edited property set already does (#12656). A set regenerated for an element created in the session, such as a copy, gets new GlobalIds. A set still written for another element keeps its own, and a merge bake still writes fresh ones. A type object's own quantity set is copied as before, with a new GlobalId. The TypeScript exporter and the Rust step-log writer do the same.
