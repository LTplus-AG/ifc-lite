---
"@ifc-lite/viewer": patch
"@ifc-lite/viewer-embed": patch
---

Embedded viewer: `resetColors()` now restores the colours in every loaded model. Before, elements of a model that was not the active one kept the colours from `setColors()`. When a load is replaced by another one before it has finished, `loadModel()` and `loadModelBuffer()` now reject. Before, they resolved with figures of the other file.
