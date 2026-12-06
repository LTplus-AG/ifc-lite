---
"@ifc-lite/geometry": minor
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Speed up click-to-first-visible-geometry across cold loads, warm reloads, and large models:

- `@ifc-lite/geometry`: add `@ifc-lite/geometry/scout` subpath (`prewarmGeometryWorkers`, `releaseWarmGeometryWorkers`, `startPrefixGeometryScout`), standby worker handoff in `processParallel`, and HTML boot `WebAssembly.Module` adoption in `compileSharedWasmModule`.
- `@ifc-lite/renderer`: prewarm `GPUDevice` after the capability probe, initialize secondary pipelines/overlays/picker lazily, hoist and layout-mask `DrawStream` pipelines across model swaps, and support `RenderOptions.deferPostPasses` to skip speculative shader compiles while loading.
- `@ifc-lite/viewer`: add HTML boot WASM `compileStreaming` prewarm plugin, synchronous single-`.ifc` pick routing, speculative prefix scout with direct GPU upload and clean authoritative/cache handoff, deferred WebGL context teardown during loads, and targeted store selectors in `ViewportContainer`.
