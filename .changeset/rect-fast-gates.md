---
"@ifc-lite/wasm": patch
---

The fast path for rectangular openings no longer returns a wrong wall in four cases. Three openings with a web of 31 to 122 µm between two of them and a third that touches one along a corner line gave an open mesh. An opening that reaches into the wall by less than the fast path's grid (about 15 µm near the model's origin, half a millimetre 1 km away) or is thinner than that was left out. A wall with a missing triangle was repaired as if it were a whole box, and an opening with a bound that is not a number was cut up to the end of the wall. The last three now go to the exact kernel; the first keeps the closed cut. These walls still take the fast path: a box whose faces split a shared edge at different points, have seams of less than about 0.1 mm or are wound the wrong way, and one with an opening that lies on its face up to f32 rounding, which cuts nothing.
