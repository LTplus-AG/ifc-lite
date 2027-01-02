---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Flat faces of an `IfcAdvancedBrep` that a file gives the wrong way round are now turned to look outward, where the solid also has openings written as filled faces that were cut into it. Only a face whose whole rim runs the wrong way beside the faces next to it is turned. All flat faces it hangs together with in the file then have to agree with the direction of their edge loops, and at least one of them has to lie in a side of the box round the solid and look out, with none there looking in. No edge loop may reach beyond that face in the numbers of the file. Flat faces connected to an edge that more than two triangles use are left as they are, and so is a whole solid if one of its faces cannot be drawn, or only without any area, or if one of its loops has a gap or no area. Window frames, wall sockets and window handles written by Revit showed such faces from behind, and adding up their triangles gave a wrong volume. Only the order of corners within those triangles changes.
