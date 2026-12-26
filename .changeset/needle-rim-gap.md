---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A long steel member that is cut, for example square to its length, no longer loses a narrow triangle that both neighbouring faces still need, which used to leave a hole along the member. The triangle only comes back where the neighbouring faces store its corners exactly alike; where they differ by a rounding step, the hole stays as before (#14824), and triangles lower than about 0.03 mm (twice the source cleanup grid) stay out. The final degenerate-triangle cleanup keeps any triangle whose every edge is paired, and drops a restored triangle if a later merge or placement duplicates or opens it.
