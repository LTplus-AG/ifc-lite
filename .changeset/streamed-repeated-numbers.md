---
"@ifc-lite/viewer": patch
---

An object of a very large IFC file whose number appears twice in the file is shown once, where the first of the two stands. The viewer streams IFC files from 500 MiB. It put both into the 3D view, but the mesh of a number always comes from the first record in the file, so the first object appeared a second time in the place of the other. The second object is still not shown, because its number belongs to the first. To notice a repeated number, the viewer uses at most 64 MiB of memory, enough for about 537 million consecutive numbers. Beyond that both are still taken, as before. Files opened before are scanned again once.
