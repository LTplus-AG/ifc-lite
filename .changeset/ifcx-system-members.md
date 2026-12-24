---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

An IFCX export says which elements belong to a system or zone. The members were lost before, from an IFC file as well as from an IFCX one. A `changesOnly` file holds the systems of an element when the session changed them.

IFCX has no way to state the members of other groups, such as an `IfcGroup` or `IfcAsset`. `stats.groupMembersLeftOut` lists those groups, and the viewer and `ifc-lite convert --schema IFC5` name them.
