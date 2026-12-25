---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
---

An IFCX export of a file with several projects writes each quantity in the units of the project its element belongs to. Before, the units of the first project counted for all of them, so a length of 3000 in a second project in millimetres was written as 3000 m and not as 3 m. A quantity of an element without a project is left out and named in `stats.quantitiesLeftOut` where the projects have different units.

For a model without its source text, areas, volumes, weights and times are left out and named too, unless its units were stated. Before, areas and volumes were worked out from the length unit, although the file may have declared another unit for them. A model that a server opened in metres keeps its areas and volumes. Its weights and times are left out and named like those of any other server model, because the server does not state their unit.

A `changesOnly` export now removes the old properties and quantities of an element that left its project where their units are no longer known. Before, laying it over its source kept them.
