---
'@ifc-lite/create': minor
---

Write the product data of IFCX files with ifcx-param data in the IFC4 and IFC4.3 export.

`exportParametricIfcx` now writes property sets with typed values and their units, standard properties that a definition names, catalogue entries with accessories, ports, materials, classifications and a reference to the definition. An error in the data of one entity drops that entity with a report. The export still stops when the file has no `IfcProject`, when a spatial node has a transform that IFC cannot hold, and when two entities would have the same GlobalId. A baked part that names no material gets the default of its definition when the file has a node for it, and else none, with a report.

The export reports elements with no storey and uses the first storey of their building in tree order. Inputs follow the type edge for the class of the occurrence.
