---
"@ifc-lite/wasm": patch
---

Refuse coordinate lists whose points are not three values long instead of shifting every later vertex. Build the shared styled-item lookup the same way whichever decoder mode builds it first. Re-resolve a length unit scale cached by a lossless read after the decoder switches to strict. Georeferencing now matches the TypeScript parser: a short X-axis direction keeps its rotation, `map_to_local` inverts a small axis scale, a lone XAxisAbscissa or XAxisOrdinate means no rotation, the IfcSite and ePSet fallbacks no longer carry a blank CRS's WKT or MapUnit details, and MapUnit prefixes and blank unit names are read the same way the TypeScript parser reads them.
