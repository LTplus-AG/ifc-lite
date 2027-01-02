---
"@ifc-lite/viewer": patch
---

Positions of repeated elements in models far from the origin no longer contain the model's distance from the origin twice. This affected `bim.model.bounds()` in scripts and extensions, and the cameras of an IDS report exported to BCF while the 3D view did not have the element yet.
