---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

When exporting IFC2X3 georeferencing, both writers now require an IfcMeasureWithUnit record when deriving a scale from a conversion factor. They refuse the conversion if the reference points to an unrelated record with similar fields.
