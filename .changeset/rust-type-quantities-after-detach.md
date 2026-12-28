---
"@ifc-lite/wasm": patch
---

The Rust mutation-log STEP writer keeps a quantity created on a type object after its quantity set of that name was removed from `HasPropertySets` or renamed. The quantity goes into a new set, as in the TypeScript exporter, and does not take the unit of the removed one. Before, the edit was lost.
