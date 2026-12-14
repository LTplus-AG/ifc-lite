---
"@ifc-lite/lca": patch
---

Fix wrong automatic KBOB matches for masonry units and MDF. Sand-lime and calcium silicate named as brick, block or stone (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand, Backstein or Silikatputz, unless another word in the name names a different material. A masonry unit named next to a binder (mortar, render, adhesive, plaster, glue, Mörtel, Klebemörtel, Putz, mortier, enduit, colle, wherever it stands) is no longer assigned, since the name may mean the mortar. MDF next to a wood word (`wood_mdf_plate`, `Bois MDF`) matches MDF instead of Brettschichtholz, and negating wood in such a name still leaves it unassigned.
