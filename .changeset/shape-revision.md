---
"@ifc-lite/mutations": minor
---

`MutablePropertyView.getShapeRevision()` counts the edits that can change what a model draws. It is `getMutationRevision()` without the edits that cannot: properties, quantities, Name and Description, and local session history. An export can compare it to see whether its shapes are still current.
