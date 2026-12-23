---
"@ifc-lite/viewer": minor
---

The suggested ground height now always comes from open terrain (Mapterhorn), the source the Site panel uses, and no longer from what the 3D view shows (#14679). A photorealistic view could suggest the height of a roof or a tree, and the online elevation service used otherwise reported 135 m at Times Square, where the ground is at 15 m.

This applies to every place that offers a ground height: the Georeference tab, picking an origin on the map, the city shortcuts and the placement globe. The panel names the source and its height system. Where there is no terrain data, no height is offered and the panel says why. For a model whose heights are marked as ellipsoidal, a height picked on the map now gets the geoid height added, as the button in the Georeference tab already did.

The 3D world no longer waits for the ground height. The model appears first and the suggestion is filled in when the terrain service answers, without moving the camera abruptly and without replacing a height entered in the meantime.

Open-Meteo is no longer contacted.
