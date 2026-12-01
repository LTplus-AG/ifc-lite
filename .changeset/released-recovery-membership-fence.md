---
'@ifc-lite/renderer': patch
---

Released-scene device recovery now fences its instanced membership from the moment it captures it. A template removal, reshape or `clear()` while the replacement GPU device initializes no longer lets the rebuild restage a removed model and report the scene ready. A `clear()` or reshape while the recovery module loads now re-checks whether the scene is still released, so the backing is no longer replayed onto a cleared scene.
