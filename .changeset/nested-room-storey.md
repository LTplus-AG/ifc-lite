---
"@ifc-lite/parser": patch
"@ifc-lite/ifcx": patch
---

A space inside another space now has a storey as soon as the file is opened (#14643).

`spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces, at any depth, to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. The IFCX hierarchy does the same, and so does the server's data model, whose `element_to_storey` table now also lists spaces.

`effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins.
