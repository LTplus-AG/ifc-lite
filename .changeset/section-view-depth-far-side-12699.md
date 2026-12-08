---
"@ifc-lite/viewer": patch
---

A Front or Side section with Construction projection on now draws everything beyond the cut up to the far side of the model. Its view depth was a fixed half of the model extent, so a cut near the edge, which is how an elevation is made, dropped the far half of the building: on the hello-wall sample the north elevation was empty, and on the BIMcollab ARC sample the east and south outlines stopped about 2 m short of the roof. The depth is now the distance from the cut to the far end of the kept side, so a cut at the middle is unchanged and a manual depth still wins.
