---
"@ifc-lite/mutations": patch
---

Created-entity maps now structured-clone in Safari, whatever the caller: their index fields are no longer enumerable, so WebKit stops trying to copy callbacks and a WeakRef. Overlay snapshot clones that still fail throw `OverlayCloneError` naming the refused value's path instead of a bare `DataCloneError`.
