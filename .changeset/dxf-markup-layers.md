---
"@ifc-lite/viewer": patch
---

The DXF export of a 2D drawing now carries the markups the SVG export already draws: text boxes, polygon-area outlines with their area labels, and revision clouds with their labels. They are written as TEXT and polylines on `IFC-NOTES`, `IFC-NOTES-BOX`, `IFC-AREAS`, `IFC-AREAS-TEXT`, `IFC-CLOUDS` and `IFC-CLOUDS-TEXT`, sized like the SVG at the drawing scale and placed through the same section transform as the cut. The export no longer warns that DXF leaves these out.
