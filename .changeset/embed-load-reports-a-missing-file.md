---
'@ifc-lite/viewer-embed': patch
'@ifc-lite/viewer': patch
---

An embedded viewer whose engine file is missing answers `LOAD_MODEL`, `LOAD_MODEL_BUFFER` and `ADD_MODEL` with an error instead of a success with zero counts, and shows the error itself, also when a newer version is live or the browser is offline. The same holds for every other load that ends without a model.
