---
"@ifc-lite/collab": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/viewer": patch
---

An IFCX model in a shared room keeps its texture images, space boundaries and system memberships. They name other nodes of the file by path, and these paths were not moved into the room along with the nodes; a textured model could not be opened there. References by child names now lead to the same node in a room as in the file, also where several nodes on the way could be their start.
