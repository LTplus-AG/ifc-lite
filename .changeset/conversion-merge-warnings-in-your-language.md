---
'@ifc-lite/export': minor
'@ifc-lite/viewer': patch
---

Most warnings about a schema conversion are now shown in the chosen language, such as enum values, dates, face sets or material properties that the target schema cannot hold. So are the warnings about storeys, shapes, containers and relationships that a merge combined, and about repeated records, relationships and openings left out of the file. `stats.warningDetails` has an entry for each of them, with the values in the line. The lines in `stats.warnings` do not change.
