---
"@ifc-lite/wasm": patch
---

The retained engine copies a typed array from the caller (the `ids` of a retained run, a byte array it rejects) by its internal length. A `length` property defined on the array itself no longer matters.
