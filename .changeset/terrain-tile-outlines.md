---
'@ifc-lite/renderer': patch
---

No outline is drawn between the tiles of a terrain any more. Terrain is cut into tiles that are entities of their own, and the edge pass drew each cut as an object outline, a grid on the ground. The outlines of the model on the terrain, of a selected tile and between ordinary elements are unchanged. This applies wherever two meshes with `smoothNormals` touch: only a step or crease between them gets a line.
