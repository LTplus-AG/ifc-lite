---
"@ifc-lite/wasm": patch
---

The geometry data export (the `ifc-lite-geometry-data` JSON) keeps the faces of an element about 9e12 m or more from the origin. Its vertex merge used an integer grid index that stopped growing there, so all vertices of a face became one and the face was dropped without a report. Output nearer than that is unchanged.
