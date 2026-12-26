---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

Warnings about georeferencing and map units after an export are now shown in the chosen language. `stats.warningDetails` of a STEP or merged export says which warning a line is, with the values in it, so that other applications can translate it too. The lines in `stats.warnings` stay English (#14777).
