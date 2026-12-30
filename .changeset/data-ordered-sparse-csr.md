---
"@ifc-lite/data": patch
---

Skip sorting and rebuilding the relationship count map when sparse entity IDs first appear in ascending order. Repeated edges keep their original order within each row.
