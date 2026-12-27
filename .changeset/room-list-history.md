---
'@ifc-lite/mutations': patch
'@ifc-lite/export': patch
'@ifc-lite/viewer': patch
'@ifc-lite/wasm': patch
---

Shared rooms and STEP export keep the latest writable list or explicit clear through Undo, Redo and snapshot restore. A refused edit reports a warning. Visible-only exports use the same list references as full exports.
