---
"@ifc-lite/mutations": major
"@ifc-lite/create": patch
---

**Breaking change for quantity replay (#15116).** When a target lacks `setQuantityInFileUnit`, `replayQuantityMutation` now throws before writing a quantity if its unit symbol would change the recorded size. For example, a file may define `ft` as 0.3 m while a write-only target interprets it as 0.3048 m. Existing callers can encounter this after recording a new edit.

If you wrap a `MutablePropertyView`, forward `setQuantityInFileUnit` to the same view. Otherwise, handle the exception and report the refused edit. Retrying with the bare symbol can change the measurement.

**Other fixes**

- A copy of a quantity no longer takes another unit of the same name when its own unit was deleted. It is saved without a unit, and the export warns.
- Resetting the unit of a renamed property no longer shows that of a predefined set with the name of its source.
- After `restoreSetOverlay`, edits of single members that the snapshot does not have are marked `undone`, so an exported journal leaves them out.
