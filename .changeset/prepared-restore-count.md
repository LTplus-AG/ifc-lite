---
"@ifc-lite/mutations": patch
---

`overlayRestoreCount` now also changes when a `prepareAtomic` draft that restored an overlay is committed, and can decrease back to its earlier value when that transaction is rolled back.

`validate()`, `commit()` and `rollback()` of a prepared transaction now also throw when `restoreOverlay` replaced the overlay in between with identical content. Before, they threw only when the content differed. The errors are the same; prepare the transaction again.
