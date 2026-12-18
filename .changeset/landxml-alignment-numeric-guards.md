---
"@ifc-lite/wasm": patch
---

LandXML alignments: station-equation validation, mapping and inverse lookup now use a tolerance scaled by both the internal station span and the displayed label instead of an absolute 1e-9, so equations at or near the alignment start/end and labels around 1e8 and above resolve instead of being refused, missed or reported as a station gap; equations closer together than that tolerance are refused as ambiguous. Clothoid validation refuses non-finite (NaN) endpoint/PI residuals instead of passing them; render sampling no longer overflows for very long primitives; and the parser refuses a duplicate `<Alignment><Start>` or a second `<PntList2D>`/`<PntList3D>` in one `<IrregularLine>` (failing the whole alignment parse, like other duplicate-leaf refusals) instead of silently keeping the last one.
