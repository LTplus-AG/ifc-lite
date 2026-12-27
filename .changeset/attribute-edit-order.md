---
'@ifc-lite/data': patch
'@ifc-lite/mutations': minor
'@ifc-lite/viewer': patch
'@ifc-lite/wasm': patch
---

The latest named or positional edit of an IFC attribute now wins in shared rooms, in the viewer, and in saved files. Undo restores the previous override in its original form, including an explicit clear (#15337).

Reverting an older edit in the Changes drawer preserves a newer edit to the same attribute. Properties shows scalar edits to fields that were unset in the file.
