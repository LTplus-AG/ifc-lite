---
"@ifc-lite/lca": patch
---

Fix wrong automatic KBOB matches from the lexical matcher. Sand-lime and calcium silicate masonry (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand or Backstein. Granite and natural stone match the natural stone slab only when named as a slab, tile, paving, cladding or floor. Names built on sand-lime, granite or natural stone in any other way (`Sand lime mortar`, `Sand lime wall`, `Granite plate`, `Granite composite`, `stone_granite_masonry`) stay unassigned instead of taking whatever their other words match, unless another word is a KBOB entry's German head noun (`Natursteinplatte (granite)`, `Granite sand`). An unexplained word that an entry in the best candidates' group has whole now ranks that entry first: `wood_mdf_plate` and `Bois MDF` get MDF instead of Brettschichtholz.
