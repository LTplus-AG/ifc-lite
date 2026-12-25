---
"@ifc-lite/parser": minor
"@ifc-lite/create": minor
"@ifc-lite/ifcx": patch
"@ifc-lite/server-bin": patch
---

A space inside another space now has a storey as soon as the file is opened (#14643).

`spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting, and an element held only by an `IfcRelNests` has no storey there.

`effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey of the file that is not connected to the project never counts. `effectiveStoreyId` returns `undefined` for the elements on such a storey. A storey created in the session counts while it or the new building above it has no parent yet, also when its building was deleted in the session. For this, `EffectiveSpatialContext` has a new optional function `isCreated`. A caller that builds its own context and leaves it out gets no storey for a new storey until the storey is connected to the project.

`resolveDuplicateSource` follows the same rule. A storey of the file that is not connected to the project counts once a relationship added in the session connects it.

The server parses a file again the next time a client uploads it, so that its rooms get their storeys: the data model key moves to `-datamodel-v15`. A model opened only by its hash answers `404` until you upload the original file again.
