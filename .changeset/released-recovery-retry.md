---
"@ifc-lite/renderer": patch
---

Released-scene device recovery (#10264) fixes, deferred from #12210:

- A retry after a failed attempt no longer reports `ok` with nothing drawn. The failed attempt's reset left the scene with no CPU geometry, so the retry took the ordinary restore on an empty scene. Until a recovery succeeds or `clear()` brings new content, the scene now reports `cpu-geometry-released`: the retry rebuilds through the registered `ReleasedSceneRebuild`, or is refused without one.
- `Scene.resetReleasedForRebuild()` leaves the scene released. A successful rebuild that replayed no flat geometry used to leave it marked as holding CPU geometry, so the next loss took the ordinary restore of vertex-less templates.
- Instanced templates added while the replacement device initializes are passed to the rebuild in `instancedModelIndices` instead of being dropped by the reset.
