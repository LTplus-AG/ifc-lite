---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

STEP exports (both native Rust and TypeScript) now traverse nested `IfcComplexProperty` and `IfcPhysicalComplexQuantity` containers transitively in `retainSharedAtoms` so withheld property and quantity members that remain reachable through a kept or reused complex container are preserved without dangling references, while unreachable members continue to be dropped.
