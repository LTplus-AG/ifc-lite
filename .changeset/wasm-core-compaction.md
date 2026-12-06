---
"@ifc-lite/wasm": patch
"@ifc-lite/codegen": patch
---

Compact generated Rust `IfcType` tables, `SchemaSlot` declaration masks, fixed-width exact-kernel operations, and single-threaded WASM build profile (`[profile.wasm-core]` with `build-std` `optimize_for_size` and cold leaf crate `-Oz`) to reduce single-thread WASM bundle size with zero public API or panic-telemetry changes.
