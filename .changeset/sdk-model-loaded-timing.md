---
"@ifc-lite/sdk": patch
---

The documentation of `model:loaded` now says when it is sent: once per model, when its data can be read. Until then, calls that read or change model data can throw.
