---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
---

A STEP record that is refused because it holds more than 256 attributes or 16,777,216 values is now reported when the file loads. Each load logs a refused element, relationship, property set or property (single or complex) once, though a few later readers, such as a repeated cost extraction, can log it again. It leaves elements out of the entity table, where a wall used to stay with its name but without attributes. A refused spatial container, such as a building, a storey or a spatial zone, is reported too but keeps its row, so what it contains stays in the spatial hierarchy. A refused property or quantity set stays linked to its elements but has no values, both after a fresh load and from the cache. A refused record stays in the id index, so an export still writes it back, and the drop census counts it as skipped unless the store still holds its row or its links. Geometry records are not checked at load; the geometry pass counts those it refuses. If the parser refused a record while loading, it says so on `onDiagnostic` (`refused: …`), and the viewer does not cache that load, so reopening the file reports the record again. The Rust data model, which the server and the cache use, names the refused records in one warning; as before, it leaves out a refused container.
