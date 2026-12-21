---
"@ifc-lite/parser": patch
---

Refresh cached type assignments after edits or relationship index changes. Bound the work needed to read large relationship lists and report incomplete quantity reads instead of returning partial totals.

When the model-wide quantity inventory is too large, type properties still use the selected element’s relationships. A lookup that exceeds its own relationship or reference limit returns no type properties.
