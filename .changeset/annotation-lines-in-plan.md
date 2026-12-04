---
"@ifc-lite/viewer": patch
---

Show `IfcAnnotation` linework and dimensions in the 2D plan when "Use symbolic representations" is on. They were kept by the view-depth slab and then dropped again by the cut-entity filter, because a curve-only annotation has no mesh for the cutter to produce.
