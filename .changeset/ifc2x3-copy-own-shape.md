---
"@ifc-lite/create": patch
---

Duplicating or copying an element in an IFC2X3 model now exports a valid file.
The copy gets its own shape and shape representations instead of sharing the
source's, and joins the source's existing property relationship instead of
adding a second one for the same property set, as IFC2X3 allows only one of
each. IFC4 and later models are unchanged.
