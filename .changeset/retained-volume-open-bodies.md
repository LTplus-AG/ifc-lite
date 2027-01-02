---
"@ifc-lite/cli": minor
---

`volumeM3` in the retained JSON report can now be `null` where a number stood.

A volume is only given for a closed body whose faces point outwards. Before, open, inverted and doubled bodies got a number too, and it was wrong. A product with such a part also gets `null`. Its shape is still exported. Hollows inside a body are still subtracted.
