---
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/server-bin": patch
---

A space inside another space now has a storey as soon as the file is opened (#14643).

`spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting, and an element held only by an `IfcRelNests` has no storey there.

`effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey that is not connected to the project never counts.

`resolveDuplicateSource` follows the same rule. A storey added in the session counts as soon as a relationship, saved or not, connects it to the project; before that the duplicate gets no storey, as after saving and reopening the file.

The server parses a file again the next time a client uploads it, so that its rooms get their storeys: the data model key moves to `-datamodel-v15`. A model opened only by its hash answers `404` until you upload the original file again.
