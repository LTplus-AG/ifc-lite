---
"@ifc-lite/wasm": patch
---

The fast path for rectangular openings no longer returns a wrong wall in four cases. Three openings with a web of 31 to 122 µm between two of them and a third that touches one along a corner line gave an open mesh, and an opening that reaches into the wall by less than about half a millimetre was left out. A host with a missing triangle was repaired as if it were a whole box, and an opening with a bound that is not a number was cut up to the end of the wall. The last three now go to the exact kernel; the first keeps the closed cut.
