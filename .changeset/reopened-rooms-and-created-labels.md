---
"@ifc-lite/mutations": patch
"@ifc-lite/viewer": patch
---

Reopened models served from the browser's stored copy now work in room detection, and label edits on session-created elements are tracked accurately:

- **Rooms (assistant and Room tool):** room detection reads stored wall and space shapes plus instanced walls on demand instead of reporting that walls cannot be read, refuses turned/moved or unreadable stored copies cleanly, and leaves flat meshes out of memory.
- **Label edits on session-created elements:** editing raw `Name` or `Description` positions (`2` or `3`) on an `IfcRoot` element created in the session no longer forces an in-progress export or view PDF to be refused, while edits to positions `2` or `3` on records without a `GlobalId` remain shape-changing.
