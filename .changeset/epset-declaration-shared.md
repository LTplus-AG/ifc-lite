---
"@ifc-lite/parser": minor
"@ifc-lite/sdk": patch
---

`bim.georef.get()` on an edited IFC2X3 model now decides from the reader's own ePSet rule, so it agrees with a reparse of the export (#12731). An `ePSet_MapConversion` with zero offsets and no `TargetCRS`, beside an `ePSet_ProjectedCRS` with no Name or a blank one, reads as no georeference instead of an unnamed zero one. A conversion set with a `TargetCRS` and no `ePSet_ProjectedCRS` reads with the CRS named by that `TargetCRS`. The parser exports the rule as `ePSetDeclaration`.
