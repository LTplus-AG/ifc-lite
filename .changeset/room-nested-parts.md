---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
"@ifc-lite/collab-server": patch
---

In a shared room, a part nested in an element, such as a port of an air terminal, is now under that element in everyone's model and in the default IFCX download. Before, it belonged to nothing in other people's models and the download left it out.

The IFCX snapshots a collaboration server writes, and one person's changes as a layer (`extractUserLayer`), now have an element added after sharing under its storey or parent. `readableSnapshot` in `@ifc-lite/collab` does this for any snapshot of a room.
