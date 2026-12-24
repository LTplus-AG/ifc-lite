---
"@ifc-lite/wasm": patch
---

Rust only, in `ifc-lite-export`. Deleting an element, or the relationship to its opening, no longer removes another element that a malformed file names where the opening belongs. Only the relationship goes. The same holds for projections and surface features (#15055).
