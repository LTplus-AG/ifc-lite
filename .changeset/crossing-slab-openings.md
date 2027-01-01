---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A slab with two through openings whose outlines cross loads faster when it also has openings the 2D cut cannot take. When the 2D cut refuses such a slab, for whatever reason, the crossing outlines are merged into one and the cut is tried once more. The result is kept if the other openings can then be cut without the boolean kernel. Before, every opening of the slab went through the 3D cuts. Such a slab gets other triangles, and its volume can differ by about 0.001 %.
