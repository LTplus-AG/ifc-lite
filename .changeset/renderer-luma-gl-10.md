---
"@ifc-lite/renderer": patch
---

Migrate Gaussian splat rendering dependencies from `@luma.gl/core`, `@luma.gl/webgpu`, and `@luma.gl/splats` 9.4.2 to the consolidated luma.gl 10.0.6 packages (`@luma.gl/core` and `@luma.gl/engine`), dropping the now-upstreamed `depthConvention` and `depthInterval` local patch hunks while retaining the `sortMetric` and GPU-only/packed-SH extensions.
