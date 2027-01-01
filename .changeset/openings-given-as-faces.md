---
'@ifc-lite/wasm': patch
'@ifc-lite/server-bin': patch
---

Openings in an `IfcAdvancedBrep` that a file gives as a second filled face, instead of a hole in the first one, are now cut where the edge loops prove them. A solid without a cylindrical or revolved face is never cut. Bollards written that way close, and the recesses of wall sockets and window handles are no longer covered. Sockets and handles can still have open edges, or show a face from behind, where a round part ends at a slope.
