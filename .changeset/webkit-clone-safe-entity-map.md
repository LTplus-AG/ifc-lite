---
"@ifc-lite/mutations": patch
---

Created-entity maps now structured-clone in Safari: their index fields are no longer enumerable, so WebKit stops trying to copy callbacks and a WeakRef. When a whole-overlay snapshot clone still fails, the error is named `OverlayCloneError` and its message gives the path of the refused value, instead of a bare `DataCloneError`.
