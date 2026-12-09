---
"@ifc-lite/renderer": patch
---

A model heading set under Reposition turns the whole model about its pivot again (#13079). The scene's placed copy of a mesh now follows the vertex arrays the heading bake swaps in, instead of drawing the old, unturned vertices around the turned origin, which spun every element about its own local frame.
