---
"@ifc-lite/viewer": minor
"@ifc-lite/renderer": patch
---

Make selected elements see-through without changing the IFC. The Elements ribbon has a Transparent toggle, an Opacity menu (10 to 90%) and Reset transparency; the element context menu has the same toggle and an Opacity submenu. Reset Colors also makes transparent elements solid again. In the renderer, `RenderOptions.transparencyOverrides` now also fades GPU-instanced occurrences, which it previously skipped.
