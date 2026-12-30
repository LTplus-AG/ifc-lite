---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
---

Curtain walls, doors, windows and openings that someone adds after joining a shared room are now drawn in 3D for everyone in the room. A wall gets the hole of its door, window or opening, which follows when the door, window or opening is moved or resized, and undo closes it again. Stairs and railings are drawn the same way. Until now these elements were in the tree and in the owner's file, but not on screen.

`@ifc-lite/create`: geometry frame reads unwrap `{ real }` dimension tokens so curtain wall members and railings resolve their shapes, and placement attribute reads resolve shared-room records without source file bytes so moves on rotated storeys follow the storey axes.
