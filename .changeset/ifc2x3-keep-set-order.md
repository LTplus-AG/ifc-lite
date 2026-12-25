---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

Saving as IFC2X3 keeps the order of property and quantity sets with the same name on an element where the file allows it.

IFC2X3 lets one relation name a set, so relations to one set are joined. The first one in the file took the set, which could move it in front of another set with the same name; an edit by that name then reached a different set. A later relation now takes the set when that keeps the order. Where elements carry two such sets in opposite orders, one of them still changes, and the export still warns about it (#14834).
