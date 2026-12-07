---
"@ifc-lite/wasm": patch
"@ifc-lite/codegen": patch
---

Compact generated Rust `IfcType` tables (with boxed `UnknownIfcType`), `SchemaSlot` declaration masks, fixed-width exact-kernel operations, and single-threaded WASM build profile (`[profile.wasm-core]` with cold leaf crate `-Oz`; exporters moved to `-Oz` `[profile.wasm-extras]`) to reduce single-thread WASM bundle size and native parse/geometry instruction counts with zero public API or panic-telemetry changes.
