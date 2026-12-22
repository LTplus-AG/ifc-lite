---
"@ifc-lite/export": patch
"@ifc-lite/create": patch
---

Keep every property set when one `IfcRelDefinesByProperties` names several (#14583).

In an IFC4 file one relation can attach several sets at once, as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or a bare list. STEP export in `@ifc-lite/export` did not index such relations. An edited set was written beside its old version, a deleted property or set stayed in the file, and an element that shared the relation could lose a set and be left with a reference to a record that was never written.

The export now reads every set of a relation, in both spellings. When an element leaves only some of the sets, it gets a relation of its own for the ones it keeps. All other elements stay on the original relation, with every set in its place. Deleting a set, or hiding elements in a visible-only export, also no longer leaves a typed list naming a record that is not in the file.

Splitting a wall, slab, column, beam or room in `@ifc-lite/create` no longer gives the new piece a set that was deleted on the source, or a second set of a name it already has, when the relation names several sets.
