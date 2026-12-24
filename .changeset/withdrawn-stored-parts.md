---
"@ifc-lite/viewer": patch
---

A file that fails to load no longer leaves an empty model in the list when its copy in the browser cache was drawn first and turned out unreadable. With `perf.gpuOnly`, a model whose stored copy could not be used gives its geometry memory back again once the file has loaded.
