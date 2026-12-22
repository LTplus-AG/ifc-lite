---
"@ifc-lite/server-bin": patch
---

A thin wall or sheet far from the rest of the model is cut correctly on the server. A 20 mm wall with a window, 50 km from another wall, came back with 0.118 m³ instead of 0.220 m³, and a 5 mm one was wrong from about 10 km on. Meshes whose centre lies 1 km or more from the origin of the output frame now carry their position in `origin` with vertices relative to it, as the browser build always does. Read a vertex as `origin + position`.
