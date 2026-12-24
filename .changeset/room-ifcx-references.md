---
"@ifc-lite/collab": patch
"@ifc-lite/viewer": patch
---

An IFCX model in a shared room keeps its texture images, space boundaries and system memberships. They name other nodes of the file by path, and these paths were not moved into the room along with the nodes; a textured model could not be opened there.
