---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Slabs with many void formers cast into them load quickly and keep their voids. Openings that lie wholly inside a slab are now taken out before the boolean cuts and added to the result as closed cavities, at any rotation of the building in plan. Where the other openings leave the slab open, all of them are cut together as before (#14136).

Openings whose holes are already part of the element's own shape are no longer cut a second time where nothing else has to be cut, or where only void formers are cast in beside them. Such a second cut could leave a slab open and turn its cavities into solids (#14136).

**Visible change:** a slab opening that stops short of both faces and touches no other opening is now a closed cavity, as modelled. In axis-aligned slabs with an irregular outline, a BREP body or very many openings, such an opening used to be cut through as a visible hole if it was at least as wide as the slab is thick. Where the gap to a face is about 1 mm or less, the opening can still be cut through. Walls are unchanged: a window that stops short of the wall faces is still opened.
