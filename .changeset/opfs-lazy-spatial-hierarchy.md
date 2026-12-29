---
"@ifc-lite/viewer": patch
---

Reopening a cached IFC model from OPFS now defers building the spatial hierarchy's element-to-storey, element-to-container, container membership maps, ambiguity/reachability sets, and non-empty node element lists until each field is first read, while keeping payload bounds validation eager.
