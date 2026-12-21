---
"@ifc-lite/viewer": patch
---

Opening a point cloud no longer waits forever when the 3D view hangs while starting: after 30 seconds the load stops with a message, and Cancel works during the wait. A point cloud opened before the 3D view has appeared now waits for it instead of being refused.
