---
"@ifc-lite/viewer": patch
---

Detect flat bare-earth Google 3D Tiles on non-3D land by mesh detail across local tiles rather than bounding radius alone, so places without 3D buildings fall back to the open 3D World while flat spots inside 3D cities stay photorealistic (#14678).
