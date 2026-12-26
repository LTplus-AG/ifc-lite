---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

Warnings about georeferencing and map units after an export, and about merged models that were converted to one length unit, are now shown in the chosen language. `stats.warningDetails` of a STEP or merged export says which warning a line is, with the values in it, so that other applications can translate it too. The lines in `stats.warnings` stay English. The reason why the geometry of a model could not be moved to its map conversion, as in an upload to Cesium ion, is still shown in English (#14777).
