---
"@ifc-lite/viewer": patch
---

Daylight in Live rendering no longer depends on the arrival order of meshes or triangles (#15191). `bakeDaylight` now averages the integer 0-255 sample colours per solid cell instead of keeping the last triangle written, so daylight in cells shared by several colours looks slightly different from before and is now always the same across openings.
