---
"@ifc-lite/lca": patch
---

Fix wrong automatic KBOB matches for sand-lime, natural stone and MDF names. Sand-lime and calcium silicate named as brick, block, stone or masonry, in either order (`stone_sand-lime`, `brick sand lime`, `Silico-calcaire brique`), now match Kalksandstein instead of Sand, Backstein or Silikatputz. Granite and natural stone match the natural stone slab or worktop when named as a slab, tile, paving or worktop; otherwise the lexical matcher no longer lets the other words pick a product (`Granite façade`, `stone_granite_masonry`), while other matchers still can. MDF with a wood word anywhere in the name (`wood_mdf_plate`, `MDF Platte Holz`) matches MDF instead of Brettschichtholz. A unit named next to a binder or sealer (mortar, adhesive, plaster, glue, Klebemörtel, Putz, mortier, enduit, colle, wherever it stands), or next to another material (`Sand lime brick Steinwolle`, `MDF Sand`), is no longer assigned.
