---
"@ifc-lite/viewer": patch
---

Cut building pad works again after the first cut on detailed terrain. Only the ground near the pad is worked on now; before, one cut made the whole terrain about six times larger, and the next cut was refused. A pad that was cut earlier stays open after the model has moved, as before; load the terrain again to close it. If a pad cannot be cut, the message says what to do.
