---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": patch
---

A large file loaded in the browser through the sharded pre-pass now colours an element from its type's material when the element has no material of its own, the same as every other load path. `finalizePrepassStyles` and `finalizePrepassStylesFromSource` take the `IfcRelDefinesByType` spans as a new optional last argument, `definesByTypeSpans`; without it they behave as before.
