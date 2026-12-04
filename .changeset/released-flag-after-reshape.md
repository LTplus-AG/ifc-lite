---
"@ifc-lite/renderer": patch
---

`Scene.isGeometryDataReleased()` stays true while a released scene waits for
its device-recovery rebuild, as long as the scene holds no CPU geometry.
Queued CPU geometry can make it return false. A failed attempt's reset, or a
reshape between attempts, cleared the flag, so the scene read as holding CPU
geometry it did not have.
