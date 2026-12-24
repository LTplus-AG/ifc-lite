---
"@ifc-lite/mutations": patch
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Reopened models served from the browser's stored copy now work in three more tools without reloading the file or keeping all shapes in memory:

- **Rooms (assistant and Room tool):** room detection reads stored wall and space shapes plus instanced walls on demand instead of reporting that walls cannot be read, refuses turned/moved or unreadable stored copies cleanly, and leaves flat meshes out of memory.
- **BIM ↔ scan deviation:** deviation analysis reads stored flat shapes alongside instanced shapes, keeps the uploaded BVH across COPC point-cloud LOD refreshes, and refuses unreadable, displaced, or mid-run-changed models instead of comparing against only instanced triangles.
- **Selection mesh areas:** the selection quantities panel computes triangulated surface areas from stored flat shapes on demand when an element of a reopened model is selected, shows loading while reading, and withholds rescaled or unreadable stored areas rather than showing `0 m²`.
- **Label edits on session-created elements:** editing raw `Name` or `Description` positions (`2` or `3`) on an `IfcRoot` element created in the session no longer forces an in-progress export or view PDF to be refused, while edits to positions `2` or `3` on records without a `GlobalId` remain shape-changing.
