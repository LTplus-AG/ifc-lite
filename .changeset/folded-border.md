---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A cut can leave a thin flap sticking out past the edge of a surface. Mesh cleanup now drops a free tip when its two sides fold back over a shorter border. This keeps the tip from extending the reported bounds.
