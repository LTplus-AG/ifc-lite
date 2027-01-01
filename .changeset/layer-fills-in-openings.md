---
"@ifc-lite/drawing-2d": patch
---

Plans and sections no longer fill a wall layer across a door, leave it out of part of the wall, or end it in a slanted line in the cases of #16118. The section faces in 3D and the DXF, SVG and PDF exports use the same fills.

`CutSegment` has a new optional field `reversed`: on which side of a cut line the part lies. `SectionCutter` sets it; segments without it are drawn as before.
