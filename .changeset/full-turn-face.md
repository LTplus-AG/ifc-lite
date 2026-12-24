---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

The round side of a cylinder, of a round hole or of a tube is drawn whole when the file gives it as one face that goes all the way round and meets itself at a seam. A strip of it, one step of its boundary wide (12 degrees at the default quality), was missing. The same goes for surfaces of revolution. A round face that leaves a narrower opening than such a step now has the opening in its right place.
