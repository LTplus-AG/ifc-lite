---
"@ifc-lite/wasm": patch
---

Refuse coordinate lists whose points are not three values long, or that hold no points at all, instead of shifting every later vertex. Build the shared styled-item lookup the same way whichever decoder mode builds it first. Re-resolve the length and plane-angle unit scales cached by a lossless read after the decoder switches to strict, and read the geometric context precision the same way in every decoder mode. Georeferencing now matches the TypeScript parser: a short or subnormal X-axis direction keeps its rotation, `map_to_local` inverts a small or subnormal axis scale exactly, a lone XAxisAbscissa or XAxisOrdinate means no rotation, the IfcSite fallback no longer carries a native CRS's WKT or MapUnit details, and MapUnit prefixes and blank unit names are read the same way the TypeScript parser reads them.
