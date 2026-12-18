---
"@ifc-lite/wasm": patch
---

LandXML alignments: station-equation lookups now use a magnitude-scaled tolerance so stations at or above 1e8 no longer miss equation boundaries or report false gaps; clothoid validation refuses non-finite (NaN) endpoint/PI residuals instead of passing them; render sampling no longer overflows for very long primitives; and the parser refuses a duplicate `<Alignment><Start>` or a second `<PntList2D>`/`<PntList3D>` in one `<IrregularLine>` instead of silently keeping the last one.
