---
"@ifc-lite/create": patch
---

**Deleting a room now keeps what is in it.** Furniture, other elements and rooms inside the deleted room move to the space around it, or to the storey, and one undo puts everything back. Before, they stayed in the saved file without a storey. Merging a room into another had the same fault: rooms inside the merged room now move the same way, and its elements move to the room that takes over its area. An element that already has another place, such as an assembly, keeps only that one.
