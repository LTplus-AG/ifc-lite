---
"@ifc-lite/export": patch
"@ifc-lite/create": patch
---

A copied, mirrored or split element or room that shares several property sets through one `IfcRelDefinesByProperties` now saves them as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` in IFC4 and IFC4X3. Before, STEP export wrote the bare list `(#a,#b)`, which the schema does not allow and strict readers reject. This holds for every such relation created or edited in a session, whichever form the opened file used.

STEP export to IFC2X3, which has no such list, now writes one relation per set. Before, converting an IFC4 file dropped the sets of a typed list and left a bare one in place.

A rewritten relation that repeats a set now names it once, and one that comes down to a single set names it as a plain reference.

Saving an opened file again now keeps its `IfcRelDefinesByProperties` in the order the file has them, and `serializeSubset` writes all records in file order. Both sorted them by number before, so a relation that an earlier save split could change places with a later one, and the next edit by name would reach the wrong one of two sets with the same name.
