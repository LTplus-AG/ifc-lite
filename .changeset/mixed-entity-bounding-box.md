---
"@ifc-lite/renderer": patch
---

Elements that own both plain (flat) and repeated (instanced) shapes now keep the union of both in `Scene.getEntityBoundingBox` and `boundingBoxes` regardless of upload order, both before and after `releaseGeometryData()` / `finishEphemeralStreaming()`, so camera framing, CPU picking, rectangle selection, and zone bounds include all parts (#15027).
