---
"@ifc-lite/renderer": patch
---

Fix three cases where a click or marquee could select the wrong element. The `hiddenIds` and `isolatedIds` passed to `pick()` and `pickRect()` now also apply to instanced geometry, so an element that is filtered out no longer blocks the one behind it. Very large element ids are picked whole instead of being cut to 30 or 31 bits. A pick returns no hit when its element or point cloud was edited, removed, moved, hidden or relabelled before the answer arrived.
