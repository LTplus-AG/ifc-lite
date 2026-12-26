---
"@ifc-lite/viewer": patch
---

Redoing the deletion of an element no longer counts its points, placements and relationships as hidden elements.

In the sample model `hello-wall.ifc` the viewport showed "Hidden elements · 47" after deleting the wall, undoing and redoing (#14680).
