---
"@ifc-lite/viewer": patch
---

A very large IFC file whose length or angle unit is defined through other units now has the same size and angles as when it is loaded whole. The viewer streams IFC files from 500 MiB. It followed such a unit through at most three others and then took it as metres or degrees without a warning. It now follows up to eight, with the same reader as for whole files, and also reads longer chains and loops like it. A project without an angle unit uses the radian instead of the degree.

When a conversion factor of the length unit is missing, not a number, zero, negative or too large, nobody knows how large the model is. The viewer then stops loading the streamed file and says why, instead of showing it in metres.

Files opened before are scanned again once.
