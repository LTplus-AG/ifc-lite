---
"@ifc-lite/geometry": minor
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": patch
"@ifc-lite/export": patch
---

A file that holds several projects in different length or angle units, as a merge that keeps them apart writes it, now gets every element at its true size. All of them were meshed in the first project's units, so a wall of a millimetre project came out a thousand times too large beside a metre project, and arcs were wrong between degrees and radians. The model origin is taken the same way. This applies to the browser, the server, the experimental retained engine and drawings, grid lines and alignments that work the origin out themselves. A later project whose length or angle unit has a name that cannot be read, such as `.MILLI.` with the misspelt `.METER.`, is read as in a file of its own and no longer silently in the first project's unit; one that declares no unit keeps the first project's. If a later project's length unit cannot be used at all, its objects are not drawn, and the viewer now says so. A custom worker pool passes `projectUnits` of the pre-pass on with the new `setProjectUnits`. Not covered yet: a file so large that the viewer streams it. It is still read in the first project's units as a whole, and the viewer says so when it opens. A file with projects in different units is loaded without shared instancing and without the native cut cache, so it can take longer. Files with one project, or with projects in equal units, are read exactly as before.
