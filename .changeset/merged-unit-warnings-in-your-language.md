---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

The warnings that merged models have different units are now shown in the chosen language, both when a model is kept as its own project and when a unit such as that of mass is not converted. They name the choices of the export dialog instead of the options of the package. `stats.warningDetails` of a merged export has an entry for each of them, with the number of models and the units. The lines in `stats.warnings` do not change.
