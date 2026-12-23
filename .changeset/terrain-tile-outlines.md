---
'@ifc-lite/renderer': patch
---

No outline is drawn between the tiles of a terrain any more. Terrain is cut into tiles that are entities of their own, and the edge pass drew each cut as an object outline, a grid on the ground. The outlines of the model on the terrain, of a selected tile and between ordinary elements are unchanged. This applies wherever two meshes with `smoothNormals` touch: as inside one mesh, only a crease or a step of more than about 1% of the view distance gets a line. In an HDR render, an opaque mesh with a roughness below 0.55 and no colour override keeps its outline, because reflections use that value; terrain is matte and not affected. The faded surroundings of the X-Ray view follow the same rule.
