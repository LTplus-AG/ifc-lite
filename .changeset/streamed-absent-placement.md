---
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

The streaming viewer now finds objects with no `ObjectPlacement` from their geometry. Objects explicitly placed at the origin stay there. Empty tiles no longer move the camera, and the viewer can frame the first drawable tile again when it replaces a stale index. The next open rebuilds older saved indexes.
