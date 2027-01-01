---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Keep the faces of a straight wall with rectangular openings where the file puts them. The fast cut left them up to 0.008 mm off, which added or removed up to about 350 cm³ on a large wall. A wall keeps the fast cut as it was if an opening is not an exact rectangle along the wall, if openings that touch do not agree in the file, or if a strip or a slit is so narrow that storing the wall could close it. It also keeps it if a corner is too close to the boundary between two material layers, if the finished layers would not close together or could undo the gain, or if the stored volume would not be nearer to the file. The server also keeps it in every model that it moves to the origin, because it may turn the finished walls there.
