---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

A changes-only IFCX file gives an element whose storey or other parent was deleted the place it has in a full export. With `isolatedEntityIds`, it holds the move of an element only if the selection names the element, a relation that places it, or the parent whose removal moved it. An element whose new parent is not in the file and not in its source goes below the closest parent that is, so nothing disappears from the tree.

The messages of the viewer and of `ifc-lite convert` about openings that an IFCX file does not hold as elements no longer claim that the shapes in the file have the holes. For an IFC model, the "Export modified IFC" button explains with the right reason why its georeferencing edits cannot be exported.
