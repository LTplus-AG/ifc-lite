---
"@ifc-lite/lca": patch
---

Fix wrong automatic KBOB matches from the lexical matcher. `sand-lime`, `sandlime` and the sand-lime and calcium silicate brick, block and masonry phrasings now match Kalksandstein instead of Sand. `granite` matches natural stone, so granite masonry is no longer assigned a masonry block. A word the synonyms do not explain, but which an entry in the best candidates' group names, now ranks that entry first: `wood_mdf_plate` gets MDF instead of Brettschichtholz.
