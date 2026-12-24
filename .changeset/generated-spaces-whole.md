---
"@ifc-lite/viewer": patch
---

Generating spaces from walls is now one undo step that also takes back the placements, shapes, property sets and relationships of the spaces. If it fails halfway, nothing is written. In a shared room, the spaces now reach the others with their shape, placement and relationships; before, nothing was sent.
