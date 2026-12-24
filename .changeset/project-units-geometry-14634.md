---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A file that holds several projects in different length units now gets the right model origin. The origin is taken from the first objects of the file, and all of them were read in the first project's units, so a millimetre project could move it a thousand times too far out and every object lost precision. Each object now counts in the units of its own project, in the viewer, on the server and for drawings, grid lines and alignments that work the origin out themselves. This also holds for a later project whose length or angle unit has a name that cannot be read, such as `.MILLI.` with the misspelt `.METER.`: for the origin it counts in millimetres, as it would in a file of its own, and no longer silently in the first project's unit. A project that declares no unit keeps the first project's. Not covered yet: a file so large that the viewer streams it. It is still read in the first project's units as a whole, and the viewer says so when it opens. Files with one project, or with projects in equal units, are read exactly as before.
