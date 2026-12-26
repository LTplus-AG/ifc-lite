---
"@ifc-lite/viewer": patch
---

The LCA panel no longer reads every element again after an edit of a property, a property set or a label, or when it is opened again. Only the edited elements are read. An edit that can change materials or quantities still reads its model in full.
