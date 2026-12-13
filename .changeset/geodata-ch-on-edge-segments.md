---
"@ifc-lite/geodata-ch": patch
---

Clipping vector features to a polygon now counts a polygon vertex lying on a feature's edge as touching, the same as a feature vertex on the polygon's edge. Before, the exact orientation test could miss it at LV95 magnitudes and drop the feature.
