---
"@ifc-lite/parser": patch
"@ifc-lite/wasm": patch
---

A STEP record that is refused because it holds more than 256 attributes or 16,777,216 values is now reported when the file loads, and every reader applies the same limits. The parser logs a refused element, relationship, property set or property once and leaves elements out of the entity table, where a wall used to stay with its name but without attributes. A refused spatial container, such as a building, a storey or a spatial zone, is reported too but keeps its row, so what it contains stays in the spatial hierarchy. A refused record stays in the id index, so an export still writes it back. Geometry records are not checked at load; the geometry pass counts those it refuses. The Rust data model, which the server and the cache use, names the refused records in one warning; as before, it leaves out a refused container. The fast reader for point lists now applies the same limits, so an oversized point list gives no geometry instead of geometry without properties.
