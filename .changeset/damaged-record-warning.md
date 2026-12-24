---
'@ifc-lite/geometry': patch
---

A file with a damaged record now loads with a warning when a geometry worker indexes it. The engine reported the damage, but the host read a field the engine does not send, so the record was left out of the model without a word. `onEntityIndex` now gets `malformedRecordCount` 1 for such a file and 0 for a sound one.
