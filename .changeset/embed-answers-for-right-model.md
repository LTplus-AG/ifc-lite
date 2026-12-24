---
"@ifc-lite/viewer": patch
"@ifc-lite/viewer-embed": patch
"@ifc-lite/embed-sdk": patch
---

Embedded viewer: `resetColors()` now restores the colours in every loaded model. Before, elements of a model that was not the active one kept the colours from `setColors()`.

When another load replaces a `loadModel()` or `loadModelBuffer()` call before it has finished, that call rejects. Before, it resolved with the figures of the other file. A load also rejects when only the geometry of the file could be read; the geometry stays on screen, at the camera position that the page set with `setCamera()` meanwhile.
