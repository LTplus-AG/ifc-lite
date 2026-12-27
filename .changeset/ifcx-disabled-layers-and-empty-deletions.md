---
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

Keep federated IFCX exports aligned with the layers that produced the model, even when progress callbacks add overlays. With all layers off, the viewer can still write newly created rows to JSON and IFCX. Exports that need STEP bytes refuse the retained IFCX base. Full and changes-only exports also honor clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName`.
