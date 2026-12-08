---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

GPU-driven instancing (off by default, `perf.gpuInstancing`) no longer costs GPU memory on models that do not repeat much. Switching it on now requests the instance pool: a load stays on the per-template path until it holds 16,384 instanced occurrences, then the pool takes over the templates already uploaded. The pool's tables grow with the occurrences instead of starting at 65,536 of them, and give their growth slack back when the load settles. Templates with identical geometry share one vertex and index buffer, and every pooled template shares one stand-in buffer per device instead of allocating two of its own (each buffer takes at least 64 KiB of video memory on D3D12, which cost the joint arm about 0.5 GiB on Holter). `Scene.setGpuInstancing` takes an optional occurrence threshold, and `SceneContents.getInstancingStats` (optional) reports occurrences, templates and whether the pool engaged; the viewer's `__ifc_lite_render_stats__()` hook includes it as `instancing`.
