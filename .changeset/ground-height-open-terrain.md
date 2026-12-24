---
"@ifc-lite/viewer": minor
---

The suggested ground height now always comes from open terrain (Mapterhorn), the source the Site panel uses, and no longer from what the 3D view shows (#14679). A photorealistic view could suggest the height of a roof or a tree, and the online elevation service used otherwise reported 135 m at Times Square, where the ground is at 15 m.

This applies to every place that offers a ground height: the Georeference tab, picking an origin on the map, the city shortcuts and the placement globe. The panel names the source and its height system. Where there is no terrain data, no height is offered and the panel says why. For a model whose heights are marked as ellipsoidal, a height picked on the map now gets the geoid height added, as the button in the Georeference tab already did. That mark now belongs to one model: it no longer carries over to the others and goes when the model is removed. Refreshing, syncing or re-aligning a model keeps it.

A suggested height is dropped as soon as the model has another position or the 3D world is switched off, so it cannot be saved at the wrong place. On the placement globe, a new pin or closing the dialog stops the requests of the pin before, and one time limit of 8 seconds covers the whole pick.

The 3D world no longer waits for the ground height. The model appears first and the suggestion is filled in when the terrain service answers. A height entered in the meantime is kept. If the ground turns out to lie above the camera, the camera rises to it over one second, and it goes down as gently when there is no ground height any more; a camera above the ground stays where it is.

Open-Meteo is no longer contacted.
