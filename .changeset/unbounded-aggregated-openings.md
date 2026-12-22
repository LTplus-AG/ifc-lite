---
"@ifc-lite/wasm": minor
---

Large files no longer leave windows and doors closed in walls and roofs made of parts. `UnboundedStreamScanner` now reports each part's whole from `IfcRelAggregates` in two new columns, `wholeKeys` and `wholeVals`, so a caller can cut the parts with the openings of every whole above them, as the regular load does. `prodIds` no longer lists `IfcOpeningStandardCase` and `IfcVoidingFeature`: they cut other products and were drawn as solid blocks.
