---
"@ifc-lite/viewer": patch
---

A very large IFC file whose length or angle unit is defined through other units now has the same size and angles as when it is loaded whole. The viewer streams IFC files from 500 MiB. It followed such a unit through at most three others and then took it as metres or degrees without a warning. It now follows up to eight, with the same reader as for whole files, and also reads longer chains and loops like it. A project without an angle unit uses the radian instead of the degree.

When a conversion factor of the length unit is missing, not a number, zero, negative or too large, nobody knows how large the model is. The viewer then stops loading the streamed file and says why, instead of showing it in metres.

An SI prefix that IFC does not define, such as `.BANANA.`, is now also reported on the browser console when a file is streamed: for the length unit, the angle unit and a unit that a conversion factor is stated in. A conversion factor over such a unit is kept. The report comes again when the file is opened from its saved scan.

The warning about projects in different units reads the units of a streamed file in the same way. It no longer names a unit that only the factor of a known unit such as `FOOT` seems to give, and a first project without units counts as drawn in metres and radians, as it is.

Files opened before are scanned again once.
