---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

Warnings about georeferencing and map units after an export are now shown in the chosen language. So are the notes about the schema and the georeferencing of merged models that were converted to one length unit. `stats.warningDetails` of a STEP or merged export says which warning a line is, with the values in it, so that other applications can translate it too. The lines in `stats.warnings` stay English. Still in English are the warnings that merged models have different units, whether a model was kept as its own project or a unit such as that of mass was not converted, and the reason why the geometry of a model could not be moved to its map conversion, as in an upload to Cesium ion (#14777).
