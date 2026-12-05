---
"@ifc-lite/mutations": patch
---

Created-entity maps now structured-clone in Safari because WebKit skips their non-enumerable index fields. If an overlay snapshot still fails to clone, the native `DataCloneError` includes the path of the refused value in its message.
