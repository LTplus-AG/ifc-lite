---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Solids that are closed in the file stay closed when they have very thin triangles. The cleanup that removes triangles thinner than 0.015 mm also took the ones a finely divided round bar, a narrow step or a detailed mesh needs, and left fine cracks. It now removes such a triangle only when no hole appears.
