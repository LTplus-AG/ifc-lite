---
'@ifc-lite/data': patch
'@ifc-lite/export': patch
'@ifc-lite/mutations': patch
'@ifc-lite/viewer': patch
---

The latest named or positional edit of an IFC attribute now wins in shared rooms, in the viewer, and in saved files. Undo restores the previous override in its original form, including an explicit clear (#15337).

Reverting an older edit in the Changes drawer preserves a newer edit to the same attribute. Properties shows scalar edits to fields that were unset in the file.

STEP export writes a named reference to a list attribute as a list, including when the element type is a mixed SELECT. It warns when a named value cannot represent the list and keeps an earlier positional list or the original slot. You can clear optional lists by name with `$`. Use a positional array to edit text, numeric or nested lists.
