---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

Sun shadows no longer change when the camera orbits or zooms. The shadow map keeps one stable fit: anchored on the model, limited to a few fixed zoom levels, snapped to whole texels, and used both while moving and at rest. Its camera window is now clipped against the model conservatively, so visible receivers no longer fall outside the map and render lit. Shadowed frames draw full detail instead of simplified LOD geometry, which had shaded ragged acne and spikes against the full-detail shadow map. Receiver bias now follows the texel size, faces turned away from the sun no longer sample through thin slabs, and the edge filter no longer crawls with the screen.

Simplified (LOD1) geometry no longer shades roofs and slabs dark from above. Clustering moves a face's corners onto vertices of other faces, so its vertex normals could point the wrong way; LOD1 draws now orient faces toward the eye. The manual time-of-day sun (models without a site) now crosses the south at noon, matching the georeferenced study, instead of the north.
