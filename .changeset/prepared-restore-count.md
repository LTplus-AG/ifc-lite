---
"@ifc-lite/mutations": patch
---

`overlayRestoreCount` now also changes when a `prepareAtomic` draft that restored an overlay is committed, and returns to its earlier value when that transaction is rolled back.
