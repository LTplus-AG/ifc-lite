---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

In a file in metres, an element cut by a box or a bounded half-space no longer disappears when the cut ends up to 0.13 mm before the element's end. The thin strip beside the cut stays. This covers cuts that left nothing at all of the element. A thin strip beside an opening, or beside other material that stays, can still be lost, and so can a strip of a few micrometres.
