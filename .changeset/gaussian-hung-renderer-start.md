---
"@ifc-lite/viewer": patch
---

Opening a Gaussian capture no longer waits forever when the 3D view hangs while starting. After 30 seconds the load stops with a message, and Cancel works during the wait.
