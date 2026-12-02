---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging files exported by the same authoring tool no longer writes `IfcApplication` twice. The merged file keeps one application per identifier, full name and version, which is what `IfcApplication`'s uniqueness rules require; every owner history follows to it. The Rust merged writer in `@ifc-lite/wasm` does the same.
