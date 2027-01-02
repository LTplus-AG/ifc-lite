---
"@ifc-lite/renderer": patch
---

Clicking a visible element in perspective view while another mesh batch arrived through `addMeshes()` or `loadGeometry()` could drop the click as an empty miss because the bounds sync needlessly invalidated the camera's perspective pick snapshot. Perspective `addMeshes()` and `loadGeometry()` uploads now preserve in-flight perspective pick snapshots while still updating orthographic near/far planes and keeping lane-route and clear/edit readback guards intact.
