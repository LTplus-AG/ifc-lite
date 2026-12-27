---
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": patch
---

Keep stored models when reading or decoding them is interrupted, preserve pending turns if Undo runs out of memory, and compare scans against the latest model positions before the next redraw (#15335).
