---
'@ifc-lite/geometry': patch
---

A file with a damaged record now loads with a warning when the geometry workers index it, whole or in pieces. The engine reported the damage, but the host read two fields the engine does not send, so the record was left out of the model without a word. `onEntityIndex` now gets `malformedRecordCount` 1 for such a file and 0 for a sound one.
