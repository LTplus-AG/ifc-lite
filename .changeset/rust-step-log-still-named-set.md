---
"@ifc-lite/wasm": patch
---

The Rust mutation-log STEP writer behind `exportStep` no longer drops a property set that something else still names when an edit detaches an element from it. An element related to the set by two relationships, another element's untouched relationship, or a type object's HasPropertySets kept a reference to the withheld set, so the file named a record it did not contain. The set is now withheld only when no surviving relationship or type object names it, as the TypeScript export already did.
