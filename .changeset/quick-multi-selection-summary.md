---
"@ifc-lite/viewer": patch
---

The summary of a multi-selection in the Properties panel takes less work: numbers are formatted with one stored formatter per language and format, only values that every compared element has are formatted, attributes, properties and (without unsaved edits) quantities are not read further once nothing is shared, and only the 50 elements in the list have their names read.
