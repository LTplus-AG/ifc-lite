---
'@ifc-lite/renderer': patch
---

Released-scene device recovery now reads the instanced membership to restore after the replacement GPU device initializes, so a template removal or reshape in that window is applied and a removed model is no longer restaged. A `clear()` in that window fails the attempt. A `clear()` while the recovery module loads now re-checks whether the scene is still released, so the backing is no longer replayed onto the new content.
