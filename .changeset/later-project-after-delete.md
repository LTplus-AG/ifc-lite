---
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
---

Deleting the first project of a file with several projects no longer turns a later one into metres. A later project that declares no length unit is in the units of the first, so once that is deleted its sizes have no known unit in `bim.model.units()`, `bim.quantities()`, the CSV export and material volumes. Before, a file in millimetres then came out 1000 times too large. A project with a length unit of its own keeps it.
