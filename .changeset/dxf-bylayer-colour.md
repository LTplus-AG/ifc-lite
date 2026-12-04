---
"@ifc-lite/drawing-2d": patch
---

DXF export writes entities BYLAYER (no group 62) when their colour equals their layer's colour, so layer colours in the LAYER table apply in CAD; an explicit colour is kept only where it differs.
