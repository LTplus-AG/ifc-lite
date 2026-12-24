---
"@ifc-lite/export": patch
---

A file that uses one record number twice no longer selects the wrong element by GlobalId. The GlobalId of the replaced record is reported as not found, instead of giving the record that took its number.
