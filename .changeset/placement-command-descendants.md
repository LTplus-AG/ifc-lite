---
'@ifc-lite/viewer': patch
'@ifc-lite/create': patch
---

Move, Rotate and Align carry parts placed relative to the edited IFC element when their placement can be moved safely. Move and Rotate previews show the carried parts. Generated rooms refit when a carried room divider such as `IfcWallElementedCase` moves. Wall cuts follow a carried roof or slab. The commands still refuse when an unselected element shares a placement record they would write, or when the edit would break an opening or wall join.
