---
"@ifc-lite/mutations": minor
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
"@ifc-lite/cli": minor
"@ifc-lite/wasm": patch
---

Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. STEP export preserves source property records and leaves unselected owners of shared sets unchanged.
