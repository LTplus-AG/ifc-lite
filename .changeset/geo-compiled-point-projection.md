---
"@ifc-lite/geo": patch
---

Reprojecting terrain and surrounding buildings compiles each coordinate system once per transformer instead of re-reading its definition for every point.
