---
"@ifc-lite/pointcloud": patch
---

Once the layout is known, the XYZ and PTS readers warn once per opening when they skip short rows or rows with non-finite coordinates. The warning gives the number of skipped rows and up to five line numbers. The readers still return the usable points.
