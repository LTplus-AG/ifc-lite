---
"@ifc-lite/rules": patch
"@ifc-lite/viewer": patch
---

A property or quantity `A` of the set `Q:X` and one `X:A` of the set `Q` are no longer taken for the same one (#14841). A lower bound on one and an upper bound on the other were reported as one range and exported to IDS as one facet.

In the viewer, a list made from a filter has a column for each of them, and the panel highlights only the property that the bSDD card added.
