---
"@ifc-lite/viewer": patch
---

A file that finishes loading before the 3D view has started is now also saved for the next open, so opening it again is as fast as for any other file. If the 3D view cannot start, or takes longer than 30 seconds, the viewer stops waiting for it.
