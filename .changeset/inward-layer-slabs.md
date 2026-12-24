---
"@ifc-lite/wasm": patch
---

A wall, slab or ceiling with material layers is now lit correctly when its shape has faces wound the wrong way in the file. Such faces were already corrected with "Merge Multilayer Walls" on, but with separate layers they stayed inside out and looked dark on the sunny side.
