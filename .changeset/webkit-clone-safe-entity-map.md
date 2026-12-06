---
"@ifc-lite/mutations": patch
---

Created-entity maps now structured-clone in Safari because WebKit skips their non-enumerable index fields. If an overlay snapshot still fails to clone, the native `DataCloneError` includes a diagnostic path to a value that could not be cloned.
