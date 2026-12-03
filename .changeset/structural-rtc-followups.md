---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

Structural curve members whose edge sits in an `IfcShapeRepresentation` typed `Edge` now vote for the RTC offset, so an analysis-only model written that way keeps its tubes at national-grid coordinates. A mapped source whose raw coordinates the model RTC leaves far away, because its `MappingTarget` or placement moves or turns it, is now rebased by its own anchor in f64, so mapped member tubes and mapped faces keep their precision near 5,000,000 m. Textured mapped face sets are not covered yet.
