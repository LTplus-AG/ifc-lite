---
"@ifc-lite/ifcx": patch
---

IFCX files whose node paths contain a slash can be used as layers. `parseFederatedIfcx` and `addIfcxOverlay` left out every such node, without a message. A layer entry that names a child by the names that lead to it, such as `wall/Window` for a node with another path, is still left out, now with a warning that names it. References by child names also work below a node with a slash in its own path, such as `/wall/Window`. An export of several layers says which layers hold a node it leaves out because it is not below the project.
