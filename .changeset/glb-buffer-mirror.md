---
"@ifc-lite/cache": patch
---

Preserve correct triangle winding when a GLB read into a Node Buffer shares a mesh between mirrored and other nodes. Imported indices and embedded image bytes can be changed without modifying the input buffer.
