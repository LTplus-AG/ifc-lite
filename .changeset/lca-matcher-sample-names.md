---
"@ifc-lite/lca": patch
---

Fix three wrong automatic KBOB matches from the lexical matcher. Sand-lime and calcium silicate named as brick, block or masonry (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand, Backstein or Silikatputz, except when followed by mortar, render, adhesive or plaster, which stay unassigned. A name with `granite masonry` or `natural stone masonry` (`stone_granite_masonry`, `White granite masonry`) stays unassigned instead of matching Kalksandstein or another entry its other words name. MDF next to a wood word (`wood_mdf_plate`, `Bois MDF`) matches MDF instead of Brettschichtholz, and negating wood in such a name still leaves it unassigned. Other word orders and languages match as before.
