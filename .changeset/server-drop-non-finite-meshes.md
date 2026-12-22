---
"@ifc-lite/server-bin": patch
---

The server leaves out a mesh that is placed too far out for a 32-bit float and counts its element in `stats.refused_input_elements`. Before, the mesh went out with infinite coordinates, which the JSON routes wrote as `null`. The other elements are unchanged.
