---
"@ifc-lite/viewer": patch
"@ifc-lite/viewer-embed": patch
"@ifc-lite/embed-sdk": patch
---

Embedded viewer: `resetColors()` now restores the colours in every loaded model. Before, elements of a model that was not the active one kept the colours from `setColors()`.

`loadModel()` and `loadModelBuffer()` now reject in two cases in which they used to resolve. When another load replaces one before it has finished, that one rejects; before, it resolved with figures of the other file. When a file leaves no model at all, the load rejects with the viewer's error message.
