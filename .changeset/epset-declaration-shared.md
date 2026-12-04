---
"@ifc-lite/parser": minor
"@ifc-lite/sdk": patch
---

`bim.georef.get()` on an edited IFC2X3 model now decides from the reader's own ePSet rule, so it agrees with a reparse of the export (#12731). An `ePSet_MapConversion` with zero offsets and no `TargetCRS`, beside an `ePSet_ProjectedCRS` with no Name or a blank one, reads as no georeference instead of an unnamed zero one. A conversion set with a `TargetCRS` and no `ePSet_ProjectedCRS` reads with the CRS named by that `TargetCRS`. A blank `ePSet_ProjectedCRS` Name with no `TargetCRS`, beside a conversion that places the model, reads back with the empty Name the reader gives it. A conversion component the reader refuses, such as `0x10`, refuses the conversion in `get()` too. A conversion set missing Eastings, Northings or OrthogonalHeight reads back untrusted, naming them, since the reader takes them as 0 while `update` still asks for them. The parser exports the rule as `ePSetDeclaration`, and its refusal check as `isUnrepresentableNumericValue`.
