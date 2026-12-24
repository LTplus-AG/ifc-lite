---
"@ifc-lite/ifcx": patch
"@ifc-lite/export": patch
"@ifc-lite/collab": patch
"@ifc-lite/viewer": patch
---

IFCX files whose node paths contain a slash can be used as layers. `parseFederatedIfcx` and `addIfcxOverlay` left out every such node, without a message: a file exported from a shared room came up empty when it was combined with another one. A node that a file defines is now read the same way alone and as a layer. What a layer says of a child by the names that lead to it, such as `wall/Window` for a node with another path, is still left out, now with a warning that names it.

An IFCX file exported from a shared room has the paths of the original file, so that it can be laid over it. The GlobalIds had a leading slash before. A room keeps an IFCX path exactly as it is: `/wall` and `wall` of one file are two elements, where one replaced the other.
