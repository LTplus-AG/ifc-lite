---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Niches in walls are now as deep as the file says, up to the engine's rounding of 0.015 mm. They used to come out about 0.1 mm too deep, and two niches facing each other could cut through a wall less than 0.2 mm thick between them. An opening that ends 0.06 to 0.1 mm short of a face now leaves the thin skin the file states, where it used to go through, wherever the wall stands in the model.
