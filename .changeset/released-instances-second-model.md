---
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": patch
---

With geometry kept only on the GPU (`?perf.gpuOnly`), a model made of repeated shapes only is no longer left out of clash detection, exports, sections and measuring without a message once a second model is added. Its shapes are read back from the stored copy, or the tool says that they are unavailable (#14894).
