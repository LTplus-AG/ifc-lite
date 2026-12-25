---
"@ifc-lite/export": minor
"@ifc-lite/viewer": patch
---

A section export no longer warns about elements that the section cut away, for one model and for several. A warning about a property, a set or a relation goes with its element, and stays while a kept element still uses the record. Warnings about the whole file stay. A warning can be about a group of elements, such as those with a unit that was not written, or those whose property sets changed places in IFC2X3: if the section cut away some of them, it says how many it kept and names the first three.

`stats.recordWarnings` of a STEP export says which records a line in `stats.warnings` is about: one entry with `recordId` and `message` for each record. `elementGroup: true` marks the entries of a line about a group of elements. Values written rounded are in `stats.changedValues`, as before.
