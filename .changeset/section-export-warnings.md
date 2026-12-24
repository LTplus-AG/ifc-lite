---
"@ifc-lite/export": minor
"@ifc-lite/viewer": patch
---

A section export no longer warns about elements that the section cut away, for one model and for several. A warning about a property, a set or a relation goes with its element, and stays while a kept element still uses the record. Warnings about the whole file stay.

`stats.recordWarnings` of a STEP export says which records a line in `stats.warnings` is about: one entry with `recordId` and `message` for each record. Values written rounded are in `stats.changedValues`, as before.
