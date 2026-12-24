---
"@ifc-lite/export": minor
"@ifc-lite/data": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/mutations": minor
"@ifc-lite/cli": patch
---

The IFCX export writes every element of the model, wherever it hangs, except openings; type objects are not written either. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. What the file says bounds a space is written as such, and no longer moves a wall out of its storey. Elements in a loop of relations and elements that share a GlobalId are written too.

`Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings, whose holes the shapes already have, and the type objects that the session changed. `stats.parametricDataLeftOut` lists the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.

The new option `changesOnly` writes a file that is laid over its source: it changes the place of an element in the tree only if the session created or moved it. An element of the source keeps its GlobalId there, and `stats.globalIdsLeftOut` names those whose edited GlobalId is not in the file. `changesOnly` cannot be combined with `preserveStep`.

An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file. `DerivedEntities.parametric` lists the entities of an IFCX file that have parametric data, their own or their type's.

`MutablePropertyView.getEditedEntityIds()` lists the entities that a session's edits name.
