---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": minor
"@ifc-lite/clash": patch
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/codegen": patch
---

Split secondary exporters, LandXML, clash, scan, PDF vector, appearance, and authoring tools into a lazily loaded `@ifc-lite/wasm/extras` binary stitched behind `initExtras()` (auto-loaded synchronously in Node.js), and compact Rust core codegen, serialization, and wasm build profiles so the cold-start `ifc-lite_bg.wasm` binary drops by over 60% without losing features, panic-location telemetry, or geometry speed. Added `IfcLiteBridge.ensureExtras()` and `GeometryProcessor.ensureExtras()`.
