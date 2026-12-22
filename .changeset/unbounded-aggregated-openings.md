---
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
---

Large files no longer leave windows and doors closed in walls and roofs made of parts. `UnboundedStreamScanner` now reports each part's whole from `IfcRelAggregates` in two new columns, `wholeKeys` and `wholeVals`, so a caller can cut the parts with the openings of every whole above them, as the regular load does. The viewer leaves out the openings of the wholes when there are too many for a part, and says how many parts this concerns. `prodIds` no longer lists `IfcOpeningStandardCase` and `IfcVoidingFeature`: they cut other products and were drawn as solid blocks.
