---
"@ifc-lite/parser": minor
"@ifc-lite/georef-check": patch
"@ifc-lite/sdk": patch
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

A model whose map conversion states only one of `XAxisAbscissa` and `XAxisOrdinate` is now shown without rotation everywhere (#14849).

- IFC gives neither value a default, so one alone says nothing about the rotation. The parser already read it that way; the viewer's map, sun, DXF export, point cloud alignment and placement tools, and the IFCX export, filled in the missing value and turned the model, by up to 180°.
- Moving a model without turning it no longer writes a rotation the file did not state.
- `@ifc-lite/parser` exports `mapAxisPair`, the rule itself.
- The georeferencing check also reports a lone `XAxisAbscissa` of -1, which other software may read as a half turn.
