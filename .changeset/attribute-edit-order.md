---
'@ifc-lite/mutations': patch
'@ifc-lite/viewer': patch
---

The latest named or positional edit of an IFC attribute now wins in shared rooms, in the viewer, and in saved files. Undo restores the previous override in its original form, including an explicit clear (#15337).
