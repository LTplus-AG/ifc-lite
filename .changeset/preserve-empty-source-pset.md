---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

STEP export preserves an empty source property set and its relation when editing a populated set of the same name on the same element (#15105). Deleting the set by name still removes both. The Rust STEP writer also skips journal rows marked undone.
