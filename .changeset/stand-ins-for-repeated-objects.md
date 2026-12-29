---
"@ifc-lite/viewer": patch
---

When GPU memory fills while streaming a large model, repeated objects such as trees, windows and mapped buildings in a tile that cannot fit now get small stand-in boxes too, instead of leaving their area empty.
