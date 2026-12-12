---
"@ifc-lite/clash": patch
---

Find duplicates now measures each instanced placement separately, so a sibling placement can no longer downgrade an exact match in the viewer's no-worker fallback. For multipart package inputs with exactly matched boundaries, disconnected solids contribute independent volumes. A strictly enclosed, oppositely wound shell subtracts its cavity volume even when faces are split across inputs. Already closed inputs keep their whole-input measurement.
