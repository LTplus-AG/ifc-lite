---
"@ifc-lite/mutations": patch
---

Exported journals now keep the file's unit when an edit of a renamed property is redone after a deletion or earlier unit change (#14989). The edit record stores the inherited file unit in `unit` with `unitFromFile: true`, and replay applies it when the renamed property's source is no longer live (or restores the file unit when a prior edit had overridden it) while still leaving source-unit provenance untouched on normal replay. Old journals without `unitFromFile` continue to import as before.
