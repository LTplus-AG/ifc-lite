---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

GPU-driven instancing (off by default, `perf.gpuInstancing`) no longer costs GPU memory on models that do not repeat much. The viewer sets an adaptive threshold: a load stays on the per-template path until it holds 16,384 instanced occurrences, then the pool takes over the templates already uploaded. The pool's tables grow with the occurrences instead of starting at 65,536 of them, and give their growth slack back when the load settles. Templates with identical geometry share one vertex and index buffer, and pooled templates no longer allocate placeholder buffers of their own (about 128 KiB of video memory each on D3D12). Renderer callers can opt into a threshold with `setGpuInstancing(enabled, minOccurrences)`. Omitting the threshold preserves immediate engagement. The viewer's `__ifc_lite_render_stats__()` hook reports occurrences, templates and whether the pool engaged under `instancing`.
