---
"@ifc-lite/lca": patch
---

Fix wrong automatic KBOB matches from the lexical matcher. Sand-lime and calcium silicate masonry (`stone_sand-lime`, `Sand-lime brick`, `Calcium silicate block`) now match Kalksandstein instead of Sand or Backstein; bare sand-lime and its mortar, render and plaster stay unassigned instead of becoming Sand or Kalksandstein. Granite and natural stone match the natural stone slab only when named as a slab, tile, paving, cladding or floor; bare or as aggregate they stay unassigned, so granite masonry no longer gets a masonry block. An unexplained word that an entry in the best candidates' group has whole now ranks that entry first: `wood_mdf_plate` and `Bois MDF` get MDF instead of Brettschichtholz.
