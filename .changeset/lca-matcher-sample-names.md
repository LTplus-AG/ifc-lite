---
"@ifc-lite/lca": patch
---

Fix two wrong automatic KBOB matches from the lexical matcher. Sand-lime and calcium silicate named as brick, block or stone (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand, Backstein or Silikatputz; followed by mortar, render, adhesive or plaster (also Mörtel, Putz, mortier, enduit) they no longer do. MDF next to a wood word (`wood_mdf_plate`, `Bois MDF`) matches MDF instead of Brettschichtholz, and negating wood in such a name still leaves it unassigned. Other word orders and languages match as before.
