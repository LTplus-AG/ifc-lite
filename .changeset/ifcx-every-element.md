---
"@ifc-lite/export": minor
"@ifc-lite/ifcx": patch
"@ifc-lite/cli": patch
---

The IFCX export writes every element of the model. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. Elements in a loop of relations and elements that share a GlobalId are written too.

`Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings, whose holes the shapes already have, and `stats.parametricDataLeftOut` the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.

An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file.
