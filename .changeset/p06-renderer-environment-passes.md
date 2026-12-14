---
'@ifc-lite/renderer': patch
---

Decompose per-frame individual mesh uniform packing, sun shadow pass encoding, and procedural sky pass drawing out of `Renderer` into `renderer-environment-passes.ts` and replace `RendererRecoveryHost` and `PointCloudStreamHost` casts with typed live host adapters.
