---
"@ifc-lite/wasm": major
---

LandXML alignments now refuse inputs that previously loaded with silently wrong data, which makes some formerly accepted files and probe calls throw:

- **Breaking:** a duplicate `<Alignment><Start>`, or a second `<PntList2D>`/`<PntList3D>` in one `<IrregularLine>`, now fails the whole LandXML document load (`parseLandXmlSourceBytes` and friends, terrain included) instead of silently keeping the last value.
- **Breaking:** station-equation validation now uses a tolerance scaled by the internal station instead of an absolute 1e-9. Equations closer together than that tolerance are refused as ambiguous (`LXMLA207`) by the probe and station endpoints, while equations sitting on the alignment start/end within that tolerance at stations around 1e8 and above are now accepted.
- Station mapping (distance to label) likewise scales by the internal station, so equation boundaries at large stations are no longer missed. The inverse lookup (label to distances) additionally scales by the displayed label, so large labels no longer report a false station gap, and a hit is kept inside its own station span.
- Clothoid validation refuses non-finite (NaN) endpoint/PI residuals (`LXMLA216`/`LXMLA217`) instead of passing them.
- Render sampling no longer overflows for very long primitives.
