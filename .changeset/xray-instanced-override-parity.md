---
"@ifc-lite/renderer": patch
---

X-Ray no longer ghosts an instanced occurrence that carries a deliberate colour override (alpha 0.2 or above). Flat geometry already kept such an element out of the ghost fade, so the same element rendered ghosted or in its override colour depending on whether it was instanced. A user fade (`transparencyOverrides`) still makes it translucent.
