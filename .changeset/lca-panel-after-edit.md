---
"@ifc-lite/viewer": patch
---

The LCA panel no longer reads every element again after an edit of a property, a property set or a label, or when it is opened again. Only the edited elements are read. After a bulk edit, or an edit that can change materials or quantities, the model is still read in full.
