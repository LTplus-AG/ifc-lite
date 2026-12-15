---
"@ifc-lite/viewer": patch
---

Join touching walls of one plain `IfcMaterial` in the plan cut, as layered walls already join. The geometry carries a material only for the layers of a layer set of two or more layers, so two walls of one single material kept a line across their joint. The viewer now resolves the element's own material from its model, the occurrence's before its type's. An element with several materials, or drawn from its plan symbol, still never joins, and walls of different models never do.
