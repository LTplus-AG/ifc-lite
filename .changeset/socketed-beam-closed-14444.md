---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

Repair a closed boolean body without openings, such as a beam cut by a rounded rectangle, that came out open because its cuts left points a few micrometres apart along a straight edge. The source cleanup dropped the thin triangles between those points and opened the closed mesh. Such points are now folded together first, but only where that closes the body and keeps its volume and area; any other body stays as it was. Not repaired, for example, are bodies placed through a mapped item, bodies whose cut faces were already merged into an open mesh, which can depend on where the body lies, bodies with another part that cannot be repaired, and very large bodies, because the repair stops after a set amount of work.
