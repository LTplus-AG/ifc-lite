---
'@ifc-lite/create': patch
---

`syncRoomLayoutInStore` gives every part of a room its own room when one layout change cuts it into three or more. Before, only one new room was created and the other parts belonged to no room. The original room keeps the largest part, and each new room gets its own GlobalId, the metadata and its measured areas. A change that splits one room and merges another into one of the parts no longer leaves the merged room behind with its old outline.
