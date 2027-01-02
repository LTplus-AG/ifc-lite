---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/geometry": patch
"@ifc-lite/viewer": patch
"@ifc-lite/cli": patch
---

Draw a straight `IfcSectionedSolidHorizontal` whose sections reach beyond its `IfcPolyline` as far as that line goes, instead of leaving it out. This applies when the solid is the element's only shape, both sections are the same upright rectangle, the line has two points and no opening relates to the element. Exactly one written form is accepted: a derived profile whose operator moves nothing, of an indexed curve through four listed points. The guide shows it value by value and lists the other conditions, among them at least 10 mm for each side and for the length. Every other solid that reaches beyond its line is still left out and reported as before. After an export with a map scale these beams are still not drawn when the file is opened again. The load report counts every shortened element and lists the drawn and authored lengths for up to 16, rounded down and up to whole millimetres, on a line apart from the work limits (like the other load diagnostics not when the viewer opens the model from its cache), and the two kinds no longer take each other's places in the capped list.
