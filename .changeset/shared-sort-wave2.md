---
"@ifc-lite/wasm": patch
---

The engine download is smaller: additional rare and small-slice sorts in `ifc-lite-geometry` now share compact sorting helpers on wasm32 instead of linking separate copies of the standard sort. Geometry, styles, and tie order are unchanged.
