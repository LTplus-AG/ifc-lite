---
"@ifc-lite/wasm": major
---

LandXML alignments now refuse inputs that previously loaded with silently wrong data, which makes some formerly accepted files and probe calls throw:

- **Breaking:** a duplicate `<Alignment><Start>`, or a second `<PntList2D>`/`<PntList3D>` in one `<IrregularLine>`, now fails the whole LandXML document load (`parseLandXmlSourceBytes` and friends, terrain included) instead of silently keeping the last value.
- **Breaking:** station-equation validation now uses a tolerance scaled by the internal station instead of an absolute 1e-9. Consecutive equations whose ± tolerance boundary windows overlap (closer than twice that tolerance) are refused as ambiguous (`LXMLA207`) by the probe and station endpoints, while equations sitting on the alignment start/end within that tolerance at stations around 1e8 and above are now accepted, and an authored `staBack` is accepted only when the inverse lookup's own arithmetic lands on that equation within the lookup slack, so every accepted `staBack` round-trips.
- Station mapping (distance to label) likewise scales by the internal station and decides before/on/after an equation from one signed difference, so boundaries at large stations are no longer missed and a point just before an equation is never mapped onto its ahead axis. The inverse lookup (label to distances) scales each span endpoint test by the label and its span's display origin, the candidate and that endpoint only, so large labels no longer report a false station gap and a distant span endpoint cannot hide a gap; a label within that tolerance of a boundary resolves to the boundary (so a label near a span whose display origin is ~1e9 resolves within ~1e-3), and a hit is kept inside its own station span. Two hits merge into one match only when both sit, within their own error, on the equation their spans share, so a far `staStart` or endpoint never merges two real matches. A label whose difference from the display origin overflows is a station gap.
- Clothoid validation refuses non-finite (NaN) endpoint/PI residuals (`LXMLA216`/`LXMLA217`) instead of passing them.
- Render sampling no longer overflows for very long primitives.
