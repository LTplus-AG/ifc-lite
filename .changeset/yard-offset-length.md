---
"@ifc-lite/parser": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

Geometry now uses the declared length conversion for an IfcConversionBasedUnitWithOffset with zero offset, including when another unit refers to it. A one-yard cube measures 0.9144 metres on each side. A nonzero or unreadable offset or a context-dependent length unit now triggers the existing unusable-unit warning and stops geometry generation.
