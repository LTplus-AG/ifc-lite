---
"@ifc-lite/renderer": minor
"@ifc-lite/viewer": patch
---

"Fade the rest (X-Ray)" now keeps the chosen elements solid on a model reopened from the browser's stored copy, as on its first opening. Until now they were faded together with every other element of the same colour. Coloured elements that sit among see-through ones of the same material are also drawn solid again on a reopened model. The shapes stay on the graphics card; nothing is read back into memory. New `Renderer.pendingFrameTables()` tells a caller that saves pictures when the last frame could not yet hide or fade single elements in a very large colour group; the viewer then renders again before it takes the picture, and leaves the picture out if the graphics card does not get ready within 5 seconds (#14772).
