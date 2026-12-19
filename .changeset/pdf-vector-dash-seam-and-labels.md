---
"@ifc-lite/wasm": patch
---

PDF vector conversion: the fidelity sentence written to `IfcAnnotation.Description` and the provenance set now spells out closed dashed strokes without a PDF version and closed dashed strokes with coincident caps, where it printed the raw `dashVersion` / `dashTopology` tokens. A PDF 2.0 closed dash that ends exactly on its seam is now reported as a `dashTopology` omission during preparation, as PDF 1.x already was, instead of being called exact and then refused by the planner. Planning no longer charges the shared work budget three times for each round stroke join or for an occlusion union after the bottom paint, so `geometryWork` is lower and a page near the budget limit is no longer refused for that work.
