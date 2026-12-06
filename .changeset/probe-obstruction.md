---
"@ifc-lite/wasm": patch
---

Door, shared-wall and stair and ramp room probes stop at a separate wall, or a curtain wall with its own body, touching the path from the element's centre plane to the probe point, so a thin partition flush with the face no longer lets a probe reach the room behind it. Door analysis now also meshes those elements.
