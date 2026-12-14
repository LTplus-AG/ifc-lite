---
"@ifc-lite/lca": patch
---

Fix three wrong automatic KBOB matches from the lexical matcher. Sand-lime and calcium silicate masonry (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand, Backstein or Silikatputz. Granite and natural stone masonry (`stone_granite_masonry`) stay unassigned instead of matching Kalksandstein. MDF next to a wood word (`wood_mdf_plate`, `Bois MDF`) matches MDF instead of Brettschichtholz.
