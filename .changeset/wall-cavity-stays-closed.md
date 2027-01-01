---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A cavity inside a wall stays closed as modelled (#16102). It was cut through both faces of the wall when a door or window overlapped it, or when the wall was no plain box, for instance under a sloping top.

**Visible change:** a rectangular opening that ends inside a wall or a pitched roof stays as deep as it is drawn if more than 1 mm of the wall is left behind it, the wall has one flat face on each side there, and every opening that touches it is rectangular and goes right through. A window that stops more than 1 mm short of a face therefore keeps that skin. Everything else is cut as before. Small openings under 0.1 litre beside such a cavity are cut at every level of detail.
